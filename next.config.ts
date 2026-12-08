import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // /bouquet is a standalone page: public/bouquet.html, served as-is with no site layout.
  async rewrites() {
    return [{ source: "/bouquet", destination: "/bouquet.html" }];
  },
  // One URL per page: send the .html address to the clean one.
  async redirects() {
    return [{ source: "/bouquet.html", destination: "/bouquet", permanent: true }];
  },
};

export default nextConfig;
