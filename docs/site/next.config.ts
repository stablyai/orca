import { createMDX } from 'fumadocs-mdx/next'
import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  // Keep this zone's Next assets separate from the marketing zone.
  assetPrefix: '/docs-static',
  turbopack: {
    root: process.cwd()
  },
  async redirects() {
    return [
      {
        source: '/docs/index',
        destination: '/docs',
        permanent: true
      }
    ]
  },
  async rewrites() {
    return [
      { source: '/docs.md', destination: '/docs/raw' },
      { source: '/docs/index.md', destination: '/docs/raw' },
      { source: '/docs/:path*.md', destination: '/docs/raw/:path*' }
    ]
  },
  async headers() {
    const media = 'public, max-age=2592000, stale-while-revalidate=86400'
    return [
      {
        source: '/docs/:path*(png|jpg|jpeg|webp|avif|svg|ico)',
        headers: [{ key: 'Cache-Control', value: media }]
      },
      {
        source: '/docs/oauth/client-metadata.json',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=300' }]
      }
    ]
  }
}

const withMDX = createMDX()

export default withMDX(nextConfig)
