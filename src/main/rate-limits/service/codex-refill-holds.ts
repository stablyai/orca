import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  codexReadingDenials,
  observeCodexReading,
  restoreCodexDenial
} from '../../codex/structured/catalog/codex-refill-events'
import { AtomicSnapshotWriter } from '../../persistence/atomic-snapshot-writer'
import {
  CODEX_SESSION_WINDOW_MINUTES,
  CODEX_WEEKLY_WINDOW_MINUTES
} from '../providers/codex/codex-rate-limit-window-classification'

const maxSubjects = 128
const time = lazyZodSchema(() => z.number().finite().positive())
const windowSchema = lazyZodSchema(() =>
  z
    .object({
      minutes: z.union([
        z.literal(CODEX_SESSION_WINDOW_MINUTES),
        z.literal(CODEX_WEEKLY_WINDOW_MINUTES)
      ]),
      at: time,
      resetsAt: time.optional(),
      conditional: z.boolean().optional()
    })
    .strict()
)
const entrySchema = lazyZodSchema(() =>
  z
    .object({
      subject: z.string().regex(/^[0-9a-f]{64}$/),
      retryAt: time.optional(),
      windows: z.array(windowSchema).max(2)
    })
    .strict()
)
const snapshot = lazyZodSchema(() => z.array(entrySchema).max(maxSubjects))
type Hold = z.infer<typeof entrySchema>

// Quota refusals belong to the subscription even after a new local auth epoch.
// Only negative facts cross the process boundary, never login authority or successful probes.
export class CodexRefillHolds {
  private readonly entries = new Map<string, Hold>()
  private readonly subjects = new WeakMap<ProviderRateLimits, string>()
  private loading?: Promise<void>
  private writer?: AtomicSnapshotWriter
  healthy = true

  private async load(): Promise<void> {
    try {
      const path = join(getAppEnvironment().getPath('userData'), 'orca-codex-usage-holds.json')
      this.writer = new AtomicSnapshotWriter(() => path, { fileMode: 0o600 })
      const info = await stat(path)
      if (info.size > 65536) {
        this.healthy = false
        return
      }
      const entries = snapshot.parse(JSON.parse(await readFile(path, 'utf8')))
      for (const entry of entries) {
        if (
          this.entries.has(entry.subject) ||
          new Set(entry.windows.map((w) => w.minutes)).size !== entry.windows.length
        ) {
          this.healthy = false
          return
        }
        this.entries.set(entry.subject, entry)
      }
      const before = JSON.stringify(entries)
      this.prune(Date.now())
      if (before !== JSON.stringify([...this.entries.values()])) {
        this.commit()
      }
    } catch (error) {
      this.healthy =
        !!this.writer && error instanceof Error && 'code' in error && error.code === 'ENOENT'
    }
  }

  private prune(now: number): void {
    for (const [id, entry] of this.entries) {
      entry.windows = entry.windows.filter((w) => (w.resetsAt ?? w.at + w.minutes * 60_000) > now)
      if ((entry.retryAt ?? 0) <= now) {
        delete entry.retryAt
      }
      if (!entry.windows.length && !entry.retryAt) {
        this.entries.delete(id)
      }
    }
  }

  private merge(subject: string, login: string): number {
    const entry = this.entries.get(subject)
    for (const { minutes, ...denial } of entry?.windows ?? []) {
      restoreCodexDenial(login, minutes, denial)
    }
    return entry?.retryAt ?? 0
  }

  async restore({ subject, login }: { subject: string; login: string }): Promise<number> {
    await (this.loading ??= this.load())
    return this.merge(subject, login)
  }

  deadline(result: ProviderRateLimits): number {
    return this.entries.get(this.subjects.get(result) ?? '')?.retryAt ?? 0
  }

  // Record every verified fetch before a reset retry or a slow sibling can hide it.
  observe(result: ProviderRateLimits, subject: string, login: string): void {
    this.subjects.set(result, subject)
    if (!this.healthy || !this.writer) {
      return
    }
    const now = Date.now()
    const previous = this.entries.get(subject)
    // A response in another epoch may have added a refusal while this request was in flight.
    const until = Math.max(result.usageMetadata?.retryAtMs ?? 0, this.merge(subject, login))
    observeCodexReading(result, until <= now)
    const denials = codexReadingDenials(login, now)
    if (!previous && !denials?.size && until <= now) {
      return
    }
    const windows = Array.from(denials ?? [], ([minutes, { at, resetsAt, conditional }]) => ({
      minutes,
      at,
      resetsAt,
      conditional
    }))
    const next = { subject, retryAt: until > now ? until : undefined, windows }
    if (JSON.stringify(next) === JSON.stringify(previous)) {
      return
    }
    const parsed = entrySchema.safeParse(next)
    if (!parsed.success) {
      this.healthy = false
      return
    }
    this.entries.set(subject, parsed.data)
    this.prune(now)
    this.commit()
  }

  private commit(): void {
    if (this.entries.size > maxSubjects) {
      this.healthy = false
      return
    }
    try {
      // Commit before publishing the reading, including a late extension of Retry-After.
      this.writer?.writeSync(() => JSON.stringify([...this.entries.values()]))
    } catch {
      this.healthy = false
    }
  }
}
