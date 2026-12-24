import { buildSearchIndex, type SearchIndex, type SearchPage } from './search-docs'

let pending: Promise<SearchIndex> | null = null

async function fetchSearchIndex(): Promise<SearchIndex> {
  const response = await fetch('/docs/search-index.json')
  if (!response.ok) {
    throw new Error(`Search index request failed: ${response.status}`)
  }
  const pages: SearchPage[] = await response.json()
  return buildSearchIndex(pages)
}

export function loadSearchIndex(): Promise<SearchIndex> {
  pending ??= fetchSearchIndex().catch((error: unknown) => {
    pending = null
    throw error
  })
  return pending
}
