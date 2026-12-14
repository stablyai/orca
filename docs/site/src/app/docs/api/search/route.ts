import { createFromSource } from 'fumadocs-core/search/server'
import { source } from '@/lib/source'

const search = createFromSource(source)

export async function GET(request: Request): Promise<Response> {
  const response = await search.GET(request)
  const headers = new Headers(response.headers)
  headers.set('Cache-Control', 'public, max-age=0, must-revalidate')
  headers.set('Vercel-CDN-Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400')

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  })
}
