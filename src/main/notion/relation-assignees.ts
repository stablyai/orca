import { isNotionObjectId, type NotionTaskSource } from '../../shared/notion/notion-task-source'
import { NotionApiError } from './notion-api-error'
import { notionRequest } from './notion-request'
import type { NotionPage } from './tasks'

const NAME_TTL_MS = 10 * 60_000
// Bounds what one page of tasks can spend against Notion's rate limit.
const MAX_NAME_REQUESTS = 20

/** Per token, so one organisation never reads a name through another one's connection. */
const known = new Map<string, Map<string, { name: string | null; until: number }>>()

export function notionPageTitle(page: NotionPage): string {
  const title = Object.values(page.properties ?? {}).find(({ type }) => type === 'title')?.title
  return (title ?? [])
    .map((part) => (typeof part.plain_text === 'string' ? part.plain_text : ''))
    .join('')
    .trim()
}

/** The people pages that a task is assigned to. A mapping names the property by name or id. */
export function relatedPageIds(page: NotionPage, source: NotionTaskSource): string[] {
  const wanted = source.assigneeRelation?.property
  const found = Object.entries(page.properties ?? {}).find(
    ([name, { id }]) => wanted && (name === wanted || id === wanted)
  )
  return (found?.[1].relation ?? []).flatMap(({ id }) =>
    typeof id === 'string' && isNotionObjectId(id) ? id : []
  )
}

/** Notion sends only page ids for a relation; the names are the titles of those pages. */
export async function readRelationNames(
  token: string,
  pages: readonly NotionPage[],
  source: NotionTaskSource
): Promise<Map<string, string>> {
  const cache = known.get(token) ?? new Map<string, { name: string | null; until: number }>()
  known.set(token, cache)
  const ids = [...new Set(pages.flatMap((page) => relatedPageIds(page, source)))]
  const now = Date.now()
  const missing = ids.filter((id) => (cache.get(id)?.until ?? 0) <= now)
  await Promise.all(
    missing.slice(0, MAX_NAME_REQUESTS).map(async (id) => {
      try {
        const person = await notionRequest<NotionPage>(token, `/v1/pages/${id}`)
        cache.set(id, { name: notionPageTitle(person) || null, until: now + NAME_TTL_MS })
      } catch (error) {
        // The tasks still load without the name. Only "not shared" is worth remembering.
        if (error instanceof NotionApiError && error.status === 404) {
          cache.set(id, { name: null, until: now + NAME_TTL_MS })
        }
      }
    })
  )
  return new Map(
    ids.flatMap((id) => {
      const name = cache.get(id)?.name
      return name ? [[id, name] as const] : []
    })
  )
}
