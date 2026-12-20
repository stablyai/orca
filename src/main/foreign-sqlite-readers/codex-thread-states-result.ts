import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export type CodexThreadStatesQuery = {
  codexHome: string
  /** Main's CODEX_SQLITE_HOME (null for a WSL home); the worker's env is a spawn-time copy. */
  sqliteHomeEnv: string | null
  /** Threads whose source is still unknown to the caller; archived ids always come back in full. */
  threadIds: string[]
  /** Also list every thread Codex's own app shows (live, user-started, not a subagent). */
  appThreads?: boolean
}

export type CodexAppThreadRow = {
  id: string
  cwd: string
  title: string
  updatedAtMs: number
  pinned: boolean
}

export type CodexThreadStatesRead = {
  ok: boolean
  /** The database the answer came from; a cache of earlier answers is only good for the same one. */
  dbPath?: string
  /** `[threadId, isAutomation]` for the asked threads Codex has a row for. */
  automation: [string, boolean][]
  archived: string[]
  appThreads?: CodexAppThreadRow[]
}

export function codexThreadStatesUnreadable(): CodexThreadStatesRead {
  return { ok: false, automation: [], archived: [] }
}

const resultSchema = lazyZodSchema(() =>
  z.object({
    ok: z.literal(true),
    dbPath: z.string().optional(),
    automation: z.array(z.tuple([z.string(), z.boolean()])),
    archived: z.array(z.string()),
    appThreads: z
      .array(
        z.object({
          id: z.string(),
          cwd: z.string(),
          title: z.string(),
          updatedAtMs: z.number(),
          pinned: z.boolean()
        })
      )
      .optional()
  })
)

// Validate structured-clone replies at the worker boundary.
export function parseCodexThreadStatesRead(value: unknown): CodexThreadStatesRead | null {
  const parsed = resultSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
