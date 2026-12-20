import { z } from 'zod'
import { codexThreadMetadataSchema } from '../codex/history/index/codex-thread-metadata'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type {
  CodexStateDbBackfillPendingState,
  CodexStateDbBackfillStatus,
  CodexStateDbIndexedThreadsResult
} from '../codex/history/index/codex-state-db'

/** pending is null when the request skipped the session-file count. */
export type CodexStateDbBackfillRead = {
  status: CodexStateDbBackfillStatus
  pending: CodexStateDbBackfillPendingState | null
}

export function codexStateDbBackfillReadFailure(): CodexStateDbBackfillRead {
  return {
    status: {
      kind: 'unreadable',
      stateDbPath: '',
      error: 'Codex state database read failed'
    },
    pending: 'unreadable'
  }
}

const statusSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('complete'), stateDbPath: z.string() }),
    z.object({
      kind: z.literal('incomplete'),
      stateDbPath: z.string(),
      status: z.string()
    }),
    z.object({ kind: z.literal('missing') }),
    z.object({ kind: z.literal('not-tracked'), stateDbPath: z.string() }),
    z.object({
      kind: z.literal('unreadable'),
      stateDbPath: z.string(),
      error: z.string()
    })
  ])
)
const readSchema = lazyZodSchema(() =>
  z.object({
    status: statusSchema,
    pending: z.enum(['pending', 'not-pending', 'unreadable']).nullable()
  })
)

// Validate structured-clone replies at the worker boundary.
export function parseCodexStateDbBackfillRead(value: unknown): CodexStateDbBackfillRead | null {
  const parsed = readSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

const indexedThreadsSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('ok'),
      indexedIds: z.array(z.string()),
      metadata: z.array(codexThreadMetadataSchema).optional()
    }),
    z.object({ kind: z.literal('backfill-incomplete'), status: z.string() }),
    z.object({ kind: z.literal('missing') }),
    z.object({ kind: z.literal('unreadable'), error: z.string() })
  ])
)

export function codexStateDbIndexedThreadsReadFailure(): CodexStateDbIndexedThreadsResult {
  return { kind: 'unreadable', error: 'Codex state database read failed' }
}

export function parseCodexStateDbIndexedThreadsRead(
  value: unknown
): CodexStateDbIndexedThreadsResult | null {
  const parsed = indexedThreadsSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
