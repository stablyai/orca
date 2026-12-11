import type { MetadataRoute } from 'next'

/**
 * Prevent crawlers from indexing the standalone docs Vercel origin directly.
 * https://orca.dev/robots.txt is served by the marketing zone and continues to
 * allow full indexing of https://orca.dev/docs/*.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      disallow: '/'
    }
  }
}
