import { readFile } from 'node:fs/promises'
import { z } from 'zod'

const CANARY_ID = /^ET-99\d{2}$/

export class NonCanaryItemError extends Error {
  constructor() {
    super('AI Watch adapter accepts only ET-99xx canary items')
  }
}

const CanaryId = z.string().refine((id) => CANARY_ID.test(id), { message: 'not an ET-99xx id' })

const WatchItem = z.object({
  id: CanaryId,
  title: z.string(),
  phase: z.string(),
  flow: z.string().nullable().default(null),
  costUsd: z.number().nonnegative().optional(),
  prs: z.array(z.object({ number: z.number().int(), status: z.string() })).default([]),
  updatedAt: z.string()
})
const WatchExport = z.object({ items: z.array(z.unknown()) })

export type AiWatchItem = z.infer<typeof WatchItem>

/** Fails closed: one non-canary item rejects the whole export. */
export function parseAiWatchExport(raw: string): AiWatchItem[] {
  const { items } = WatchExport.parse(JSON.parse(raw))
  const ids = items.map((item) => (item as { id?: unknown } | null)?.id)
  if (ids.some((id) => typeof id !== 'string' || !CANARY_ID.test(id))) {
    throw new NonCanaryItemError()
  }
  return items.map((item) => WatchItem.parse(item))
}

/** Read-only Watch level: shows items from an export file and never writes back. */
export function createAiWatchReader(exportPath: string) {
  return {
    connection: undefined,
    async tickets(limit: number) {
      const items = parseAiWatchExport(await readFile(exportPath, 'utf8'))
      return [...items]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, limit)
        .map((item) => ({
          id: item.id,
          phase: item.phase,
          title: item.title,
          flow: item.flow,
          body: { costUsd: item.costUsd ?? 0, prs: item.prs },
          updated_at: item.updatedAt
        }))
    },
    async events() {
      return []
    },
    async close() {}
  }
}
