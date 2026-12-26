import { source } from '@/lib/source'
import { readCleanDocMarkdown } from '@/lib/docs-metadata'

export const dynamicParams = false

export function generateStaticParams() {
  return source.generateParams().map(({ slug }) => ({
    slug: slug ?? []
  }))
}

export async function GET(_request: Request, { params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params
  const page = source.getPage(slug?.length ? slug : undefined)

  if (!page) {
    return new Response('Not found', { status: 404 })
  }

  const markdown = readCleanDocMarkdown(page.path, page.data.title, page.url)

  return new Response(markdown, {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400',
      // Keep search engines indexing the canonical HTML route rather than raw markdown.
      'X-Robots-Tag': 'noindex, follow'
    }
  })
}
