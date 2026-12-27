import type { MetadataRoute } from 'next'
import { source } from '@/lib/source'
import { getDocLastModified } from '@/lib/docs-metadata'

const siteUrl = 'https://orca.dev'

const HIGH_PRIORITY_URLS = new Set([
  '/docs/install',
  '/docs/first-session',
  '/docs/model/worktrees',
  '/docs/agents/supported',
  '/docs/agents/native-chat',
  '/docs/bots',
  '/docs/ways-to-run',
  '/docs/ssh',
  '/docs/remote-servers',
  '/docs/cli/overview',
  '/docs/mobile',
  '/docs/troubleshooting'
])

export default function sitemap(): MetadataRoute.Sitemap {
  return source.getPages().map((page) => ({
    url: `${siteUrl}${page.url}`,
    lastModified: getDocLastModified(page.path),
    changeFrequency: 'weekly',
    priority: page.url === '/docs' ? 0.9 : HIGH_PRIORITY_URLS.has(page.url) ? 0.8 : 0.7
  }))
}
