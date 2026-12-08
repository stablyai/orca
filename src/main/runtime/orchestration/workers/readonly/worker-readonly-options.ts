import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type {
  WorkerReadOnlyBaseline,
  WorkerReadOnlySessionPolicyStatus,
  WorkerReadOnlyVerification
} from '../../../../../shared/orchestration/workers/worker-readonly-contract'

// Preserves own `__proto__` keys that `z.record` drops on plain objects.
const StringMapRecordSchema = lazyZodSchema(() =>
  z.custom<Record<string, string>>((value) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return false
    }
    for (const key of Object.keys(value)) {
      if (typeof Object.getOwnPropertyDescriptor(value, key)?.value !== 'string') {
        return false
      }
    }
    return true
  })
)

const GitBaselineSchema = lazyZodSchema(() =>
  z.object({
    kind: z.literal('git'),
    head: z.string().nullable(),
    headRef: z.string().nullable().optional(),
    porcelain: z.string(),
    diffHash: z.string().nullable(),
    sharedWorktree: z.boolean(),
    dirtyFileHashes: StringMapRecordSchema.optional(),
    stagedFileHashes: StringMapRecordSchema.optional()
  })
)

const NonGitBaselineSchema = lazyZodSchema(() => z.object({ kind: z.literal('non-git') }))

const RemoteHostBaselineSchema = lazyZodSchema(() =>
  z.object({ kind: z.literal('remote-host'), hostId: z.string() })
)

const UnavailableBaselineSchema = lazyZodSchema(() =>
  z.object({ kind: z.literal('unavailable'), reason: z.string() })
)

const ReadOnlyBaselineSchema = lazyZodSchema(() =>
  z.union([
    GitBaselineSchema,
    NonGitBaselineSchema,
    RemoteHostBaselineSchema,
    UnavailableBaselineSchema
  ])
)

const ReadOnlySessionPolicySchema = lazyZodSchema(() =>
  z.enum(['enforced', 'best_effort', 'unavailable'])
)

const ReadOnlyViolationSchema = lazyZodSchema(() =>
  z.object({
    headChanged: z.boolean(),
    baselineHead: z.string().nullable(),
    currentHead: z.string().nullable(),
    added: z.array(z.string()),
    modified: z.array(z.string()),
    deleted: z.array(z.string()),
    truncated: z.literal(true).optional(),
    totalCounts: z
      .object({
        added: z.number(),
        modified: z.number(),
        deleted: z.number()
      })
      .optional()
  })
)

const ReadOnlyVerificationSchema = lazyZodSchema(() =>
  z.object({
    readonly: z.literal(true),
    method: z.enum([
      'session_policy_and_git_snapshot',
      'git_snapshot_only',
      'session_policy_only',
      'shared_worktree_unverified',
      'unavailable'
    ]),
    gitCheck: z.enum([
      'clean',
      'violation',
      'shared_worktree_unverified',
      'non_git',
      'remote_host_unverified',
      'unavailable'
    ]),
    status: z.enum([
      'clean',
      'violation',
      'shared_worktree_unverified',
      'session_policy_only',
      'unavailable'
    ]),
    gitIgnoredExcluded: z.literal(true).optional(),
    readonlyViolation: ReadOnlyViolationSchema.optional(),
    reason: z.string().optional()
  })
)

const StartOptionsReadOnlySchema = lazyZodSchema(() =>
  z.looseObject({
    readonly: z.boolean().optional(),
    readonlyBaseline: z.unknown().optional(),
    readonlySessionPolicy: ReadOnlySessionPolicySchema.optional().catch(undefined)
  })
)

export type PersistedWorkerReadOnlyOptions = {
  readonly: boolean
  baseline: WorkerReadOnlyBaseline | null
  sessionPolicy: WorkerReadOnlySessionPolicyStatus
}

export function parseWorkerReadOnlyBaseline(raw: unknown): WorkerReadOnlyBaseline | null {
  const parsed = ReadOnlyBaselineSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export function parseWorkerReadOnlyStartOptions(
  startOptionsJson: string | null | undefined
): PersistedWorkerReadOnlyOptions {
  if (!startOptionsJson) {
    return { readonly: false, baseline: null, sessionPolicy: 'unavailable' }
  }
  try {
    const parsed = StartOptionsReadOnlySchema.safeParse(JSON.parse(startOptionsJson))
    if (!parsed.success || parsed.data.readonly !== true) {
      return { readonly: false, baseline: null, sessionPolicy: 'unavailable' }
    }
    return {
      readonly: true,
      baseline: parseWorkerReadOnlyBaseline(parsed.data.readonlyBaseline),
      sessionPolicy: parsed.data.readonlySessionPolicy ?? 'unavailable'
    }
  } catch {
    return { readonly: false, baseline: null, sessionPolicy: 'unavailable' }
  }
}

export function parseRemoteAttachmentReadOnlyBaseline(
  baselineJson: string | null | undefined
): WorkerReadOnlyBaseline | null {
  if (!baselineJson) {
    return null
  }
  try {
    return parseWorkerReadOnlyBaseline(JSON.parse(baselineJson))
  } catch {
    return null
  }
}

/** Attach host-computed `readonlyVerification` to a `worker_done` payload, or strip any spoofed one. */
export function withWorkerDoneReadOnlyVerification(
  payload: string | undefined,
  verification: WorkerReadOnlyVerification | undefined
): string | undefined {
  if (!payload) {
    return verification ? JSON.stringify({ readonlyVerification: verification }) : payload
  }
  try {
    const parsed = z.record(z.string(), z.unknown()).safeParse(JSON.parse(payload))
    if (!parsed.success) {
      return payload
    }
    const obj = { ...parsed.data }
    if (verification) {
      obj.readonlyVerification = verification
    } else {
      delete obj.readonlyVerification
    }
    return JSON.stringify(obj)
  } catch {
    return payload
  }
}

export function parseReadOnlyVerificationFromPayload(
  payload: Record<string, unknown>
): WorkerReadOnlyVerification | undefined {
  const parsed = ReadOnlyVerificationSchema.safeParse(payload.readonlyVerification)
  return parsed.success ? parsed.data : undefined
}
