import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { EngineError } from '../contracts'
import type { ExternalConfig } from './config'

const API = 'https://api.notion.com'
const VERSION = '2025-09-03'
const TIMEOUT_MS = 30_000
const MAX_TRIES = 5
const PAGE_SIZE = 100
const KEYS_PER_QUERY = 50

export type NotionCard = {
  id: string
  key: string | null
  title: string
  status: string | null
  priority: string | null
  url: string | null
  createdAt: string | null
  /** When it was completed, or last edited when the card does not say. Only means something once it is finished. */
  finishedAt: string | null
  hasCompletedDate: boolean
}

const option = z.object({ name: z.string() }).nullish()
const property = z.looseObject({
  type: z.string(),
  title: z.array(z.object({ plain_text: z.string() })).optional(),
  status: option,
  select: option,
  date: z.object({ start: z.string() }).nullish(),
  unique_id: z.object({ prefix: z.string().nullish(), number: z.number().nullish() }).nullish()
})
const page = z.object({
  id: z.string(),
  url: z.string().nullish(),
  created_time: z.string().nullish(),
  last_edited_time: z.string().nullish(),
  properties: z.record(z.string(), property)
})
const queried = z.object({
  results: z.array(page),
  has_more: z.boolean(),
  next_cursor: z.string().nullish()
})
const database = z.object({ data_sources: z.array(z.object({ id: z.string() })).min(1) })

/** Notion writes one page id with and without dashes. */
export const pageIdOf = (value: string): string | null =>
  /([0-9a-f]{32})$/i.exec(value.split(/[?#]/)[0].replaceAll('-', ''))?.[1].toLowerCase() ?? null

function toCard(
  { id, url, created_time: created, last_edited_time: edited, properties }: z.infer<typeof page>,
  { idProperty, statusProperty, priorityProperty, completedProperty }: ExternalConfig['notion']
): NotionCard {
  const chosen = (name: string): string | null =>
    properties[name]?.status?.name ?? properties[name]?.select?.name ?? null
  const title = Object.values(properties).find(({ type }) => type === 'title')?.title ?? []
  const unique = properties[idProperty]?.unique_id
  const completed = properties[completedProperty]?.date?.start
  return {
    id: pageIdOf(id) ?? id,
    key: unique?.number ? [unique.prefix, unique.number].filter(Boolean).join('-') : null,
    title: title.map(({ plain_text: text }) => text).join(''),
    status: chosen(statusProperty),
    priority: chosen(priorityProperty),
    url: url ?? null,
    createdAt: created ?? null,
    finishedAt: completed ?? edited ?? null,
    hasCompletedDate: completed !== undefined
  }
}

export type NotionReader = {
  /** The cards the organisation's Tasks list shows. */
  listed: () => Promise<NotionCard[]>
  /** Cards by their key, whoever they belong to. */
  byKey: (keys: readonly string[]) => Promise<NotionCard[]>
}

/** Only ever reads: the one POST it sends is a query. */
export function createNotionReader(
  config: ExternalConfig['notion'],
  token: string,
  request: typeof fetch = fetch,
  pause: (ms: number) => Promise<unknown> = sleep
): NotionReader {
  async function read<T>(path: string, schema: z.ZodType<T>, query?: object): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      const response = await request(`${API}${path}`, {
        method: query ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'Notion-Version': VERSION,
          'Content-Type': 'application/json'
        },
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
        ...(query ? { body: JSON.stringify(query) } : {})
      })
      if (response.ok) {
        const parsed = schema.safeParse(await response.json())
        if (!parsed.success) {
          throw new EngineError(
            'invalid',
            `Notion answered something else:\n${z.prettifyError(parsed.error)}`
          )
        }
        return parsed.data
      }
      const busy = response.status === 429 || response.status >= 500
      if (!busy || attempt === MAX_TRIES) {
        throw new EngineError('invalid', `Notion answered ${response.status} to ${path}`)
      }
      await pause((Number(response.headers.get('retry-after')) || attempt) * 1_000)
    }
  }

  let source: Promise<string> | null = null
  const sourceId = (): Promise<string> => {
    source ??= config.dataSourceId
      ? Promise.resolve(config.dataSourceId)
      : read(`/v1/databases/${config.databaseId}`, database).then(
          (found) => found.data_sources[0].id
        )
    return source
  }

  async function query(filter: object | null): Promise<NotionCard[]> {
    const path = `/v1/data_sources/${await sourceId()}/query`
    const cards: NotionCard[] = []
    let cursor: string | null = null
    do {
      const answer: z.infer<typeof queried> = await read(path, queried, {
        page_size: PAGE_SIZE,
        ...(filter ? { filter } : {}),
        ...(cursor ? { start_cursor: cursor } : {})
      })
      cards.push(...answer.results.map((each) => toCard(each, config)))
      cursor = answer.has_more ? (answer.next_cursor ?? null) : null
    } while (cursor)
    return cards
  }

  return {
    listed() {
      const { people, relation } = config
      const or = [
        ...(people?.userIds ?? []).map((id) => ({
          property: people?.property,
          people: { contains: id }
        })),
        ...(relation?.pageIds ?? []).map((id) => ({
          property: relation?.property,
          relation: { contains: id }
        }))
      ]
      return query(or.length > 0 ? { or } : null)
    },
    async byKey(keys) {
      const numbers = keys.flatMap((key) => /(\d+)$/.exec(key)?.[1] ?? []).map(Number)
      const cards: NotionCard[] = []
      for (let start = 0; start < numbers.length; start += KEYS_PER_QUERY) {
        const or = numbers
          .slice(start, start + KEYS_PER_QUERY)
          .map((equals) => ({ property: config.idProperty, unique_id: { equals } }))
        cards.push(...(await query({ or })))
      }
      return cards
    }
  }
}
