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
  async headers() {
    const media = 'public, max-age=2592000, stale-while-revalidate=86400'
    // Private previews (ORCA_DOCS_NOINDEX=1) ask every crawler to stay out.
    const noindex =
      process.env.ORCA_DOCS_NOINDEX === '1'
        ? [
            {
              source: '/:path*',
              headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' }]
            }
          ]
        : []
    return [
      {
        source: '/docs/:path*(png|jpg|jpeg|webp|avif|svg|ico)',
        headers: [{ key: 'Cache-Control', value: media }]
      },
      ...noindex
    ]
  }
}

const withMDX = createMDX()

export default withMDX(nextConfig)
