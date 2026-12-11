import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type {
  GrokPlanDraft,
  GrokPlanDraftPage,
  GrokWeeklyUsage
} from '../../../shared/bots/grok-intake'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import SyncDatabase from '../../sqlite/sync-database'

const PAGE_SIZE = 25
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0)

const Event = lazyZodSchema(() => {
  const jst = z.iso.datetime({ offset: true }).refine((value) => value.endsWith('+09:00'))
  const request_id = text(200)
  return z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('grok_usage_update'),
      request_id,
      used_percent: z.number().min(0).max(100),
      reset_at: jst,
      updated_at: jst,
      note: z.string().max(500).optional()
    }),
    z.object({
      kind: z.literal('plan_draft_create'),
      request_id,
      title: text(250),
      summary: text(8000),
      details: text(32000),
      priority: z.union([text(100), z.number()]).optional()
    })
  ])
})
type GrokEvent = z.infer<typeof Event>

function asDraft(event: Extract<GrokEvent, { kind: 'plan_draft_create' }>): GrokPlanDraft {
  const { request_id, title, summary, details, priority } = event
  return {
    request_id,
    title,
    summary,
    details,
    ...(priority === undefined ? {} : { priority }),
    status: 'pending_owner_approval'
  }
}

function jstSortKey(value: string): string {
  const [clock, fraction = ''] = value.slice(0, -6).split('.')
  const withSeconds = clock.length === 16 ? `${clock}:00` : clock
  return `${withSeconds}.${fraction.replace(/0+$/, '')}`
}

export class GrokIntakeStore {
  private readonly path: string
  private db: SyncDatabase.Database | undefined

  constructor(userDataPath: string) {
    this.path = join(userDataPath, 'grok-intake', 'receipts.sqlite')
  }

  accept(payload: unknown): boolean {
    const parsed = Event.safeParse(payload)
    if (!parsed.success) {
      return false
    }
    const event = parsed.data
    const version = event.kind === 'grok_usage_update' ? jstSortKey(event.updated_at) : null
    // The event row is both the receipt and the result, so neither can commit alone.
    this.open()
      .prepare(
        'INSERT INTO grok_receipts (request_id, kind, source_version, payload) VALUES (?, ?, ?, ?) ON CONFLICT (request_id) DO NOTHING'
      )
      .run(event.request_id, event.kind, version, JSON.stringify(event))
    return true
  }

  usage(): GrokWeeklyUsage | null {
    const row = this.read()
      ?.prepare(
        "SELECT payload FROM grok_receipts WHERE kind = 'grok_usage_update' ORDER BY source_version DESC, rowid DESC LIMIT 1"
      )
      .get()
    if (!row) {
      return null
    }
    const event = Event.parse(JSON.parse(String(row.payload)))
    if (event.kind !== 'grok_usage_update') {
      return null
    }
    const { used_percent, reset_at, updated_at, note } = event
    return { used_percent, reset_at, updated_at, ...(note === undefined ? {} : { note }) }
  }

  drafts(before?: number): GrokPlanDraftPage {
    const db = this.read()
    const rows =
      db
        ?.prepare(
          "SELECT rowid AS cursor, payload FROM grok_receipts WHERE kind = 'plan_draft_create' AND rowid < ? ORDER BY rowid DESC LIMIT ?"
        )
        .all(before ?? Number.MAX_SAFE_INTEGER, PAGE_SIZE + 1) ?? []
    const page = rows.slice(0, PAGE_SIZE)
    const drafts = page.flatMap(({ payload }) => {
      const event = Event.parse(JSON.parse(String(payload)))
      return event.kind === 'plan_draft_create' ? [asDraft(event)] : []
    })
    return { drafts, nextCursor: rows.length > PAGE_SIZE ? Number(page.at(-1)?.cursor) : null }
  }

  close(): void {
    this.db?.close()
    this.db = undefined
  }

  private read(): SyncDatabase.Database | undefined {
    return this.db ?? (existsSync(this.path) ? this.open() : undefined)
  }

  private open(): SyncDatabase.Database {
    if (!this.db) {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
      const db = new SyncDatabase(this.path, { timeout: 1000 })
      try {
        db.exec(`
          CREATE TABLE IF NOT EXISTS grok_receipts (
            request_id TEXT UNIQUE NOT NULL,
            kind TEXT NOT NULL,
            source_version TEXT,
            payload TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS grok_receipts_kind_version
            ON grok_receipts (kind, source_version);
        `)
      } catch (error) {
        db.close()
        throw error
      }
      this.db = db
    }
    return this.db
  }
}
