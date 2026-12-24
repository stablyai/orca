// Connection-migration and CLI timeout retries reuse clientMutationId to avoid duplicate workspaces.
import { createHash } from 'node:crypto'
import { RETRY_NOT_REPLAYABLE_CODE } from '../../../../shared/orchestration/orchestration-retry-request-id'

// Exceed the 10-minute client create timeout with a 10-minute retry margin even after an early lost reply.
export const WORKTREE_CREATE_RESULT_TTL_MS = 20 * 60_000
// Non-evictable floor matching shipped mobile's 60s unguarded replay ceiling.
export const WORKTREE_CREATE_MIN_RETENTION_MS = 60_000
export const MAX_WORKTREE_CREATE_IDEMPOTENCY_ENTRIES = 256

type LedgerEntry = {
  fingerprint: string
  promise: Promise<unknown>
  settledAt: number | null
  timer: ReturnType<typeof setTimeout> | null
}

type CodedError = Error & {
  code: string
  data?: unknown
}

function clearEntryTimer(entry: LedgerEntry): void {
  if (entry.timer) {
    clearTimeout(entry.timer)
    entry.timer = null
  }
}

// The phone's tests load this file, and there a timer is a number.
function unrefTimer(timer: number | { unref?: () => void }): void {
  if (typeof timer === 'object') {
    timer.unref?.()
  }
}

function createCodedError(code: string, message: string, data?: unknown): CodedError {
  return Object.assign(new Error(message), { code, ...(data !== undefined ? { data } : {}) })
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize)
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {}
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    for (const [key, entry] of entries) {
      if (entry !== undefined) {
        sorted[key] = canonicalize(entry)
      }
    }
    return sorted
  }
  return value
}

function stripVolatileApprovalFields(payload: unknown): unknown {
  if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
    return Object.fromEntries(
      Object.entries(payload).filter(
        ([key]) => key !== 'approvedSetupHash' && key !== 'approvedSetupHashes'
      )
    )
  }
  return payload
}

function hashPayload(payload: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(stripVolatileApprovalFields(payload))))
    .digest('hex')
}

export function pairedDeviceMutationScope(operation: string, pairedDeviceId?: string): string {
  return `${pairedDeviceId ? `device:${pairedDeviceId}` : 'local'}:${operation}`
}

/** Drop refreshed display titles from linked references so remote title edits never block a retry. */
function stripVolatileLinkedTitle(item: unknown): unknown {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) {
    return item
  }
  const { title: _title, ...identity } = Object.fromEntries(Object.entries(item))
  return identity
}

/** Exclude ephemeral shell/inference metadata and refreshed link titles so retries from another shell match. */
function worktreeCreateFingerprintPayload(
  params: Record<string, unknown>
): Record<string, unknown> {
  const {
    clientMutationId: _mutationId,
    clientMutationReplayOnly: _replayOnly,
    creationId: _creationId,
    cliProvenanceRequest: _cliProvenance,
    callerTerminalHandle: _callerTerminalHandle,
    callerAgentSessionId: _callerAgentSessionId,
    envParentWorkspace: _envParentWorkspace,
    cwdParentWorktree: _cwdParentWorktree,
    cwdParentAmbiguous: _cwdParentAmbiguous,
    crossStoreParentInferredFrom,
    botOwner: _botOwner,
    noParent: _noParent,
    ...semantic
  } = params
  if (crossStoreParentInferredFrom !== undefined) {
    delete semantic.crossStoreParent
  }
  if (Array.isArray(semantic.linkedItems)) {
    semantic.linkedItems = semantic.linkedItems.map(stripVolatileLinkedTitle)
  }
  if (semantic.linkedWorkItem !== undefined) {
    semantic.linkedWorkItem = stripVolatileLinkedTitle(semantic.linkedWorkItem)
  }
  return semantic
}

export type WorktreeCreateDedupeOptions = {
  scope: string
  clientMutationId: string | undefined
  payload: unknown
  replayOnly?: boolean
  /** Names another write in refusals; absent for worktree creates. */
  operation?: string
}

export function worktreeCreateDedupeOptions(
  params: Record<string, unknown> & {
    clientMutationId?: string
    clientMutationReplayOnly?: boolean
  },
  pairedDeviceId?: string
): WorktreeCreateDedupeOptions {
  return {
    scope: pairedDeviceMutationScope('worktree.create', pairedDeviceId),
    clientMutationId: params.clientMutationId,
    payload: worktreeCreateFingerprintPayload(params),
    replayOnly: params.clientMutationReplayOnly === true
  }
}

export function legacyAgentLaunchCreateDedupeOptions(
  params: {
    target: {
      kind: 'create-worktree'
      create: Record<string, unknown> & { clientMutationId?: string }
    }
  } & Record<string, unknown>,
  pairedDeviceId?: string
): WorktreeCreateDedupeOptions {
  return {
    scope: pairedDeviceMutationScope('agent.launch', pairedDeviceId),
    clientMutationId: params.target.create.clientMutationId,
    payload: {
      ...params,
      target: {
        kind: 'create-worktree',
        create: worktreeCreateFingerprintPayload(params.target.create)
      }
    }
  }
}

export class WorktreeCreateIdempotencyLedger {
  private readonly entries = new Map<string, LedgerEntry>()
  private readonly minRetentionMs: number

  constructor(
    private readonly ttlMs = WORKTREE_CREATE_RESULT_TTL_MS,
    private readonly maxEntries = MAX_WORKTREE_CREATE_IDEMPOTENCY_ENTRIES,
    minRetentionMs = WORKTREE_CREATE_MIN_RETENTION_MS
  ) {
    this.minRetentionMs = Math.max(0, Math.min(minRetentionMs, ttlMs))
  }

  get size(): number {
    return this.entries.size
  }

  run<T>(options: WorktreeCreateDedupeOptions, create: () => Promise<T>): Promise<T> {
    const { scope, clientMutationId, payload, replayOnly = false, operation } = options
    if (!clientMutationId) {
      return create()
    }
    const key = `${scope}\0${clientMutationId}`
    const fingerprint = hashPayload(payload)
    const existing = this.entries.get(key)
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        return Promise.reject(
          createCodedError(
            'request_mismatch',
            operation
              ? `${operation} request ${clientMutationId} was already used with different parameters.`
              : `Worktree create request ${clientMutationId} was already used with different parameters. Retry with the exact original parameters, or omit --retry-request to start a new create.`,
            { effectsApplied: false, requestId: clientMutationId }
          )
        )
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Key scopes each operation type, so matching keys share result type T.
      return existing.promise as Promise<T>
    }
    if (replayOnly) {
      return Promise.reject(
        createCodedError(
          RETRY_NOT_REPLAYABLE_CODE,
          operation
            ? `${operation} request ${clientMutationId} is not remembered by this host. Nothing was done by this retry.`
            : `Worktree create request ${clientMutationId} is no longer in this host's active or recent create ledger (it may have expired, been evicted, or the host may have restarted). Nothing was created by this retry; inspect worktree ps before deciding whether to start a new create without --retry-request.`,
          { effectsApplied: false, requestId: clientMutationId, reason: 'receipt_absent' }
        )
      )
    }
    if (!this.ensureCapacity()) {
      return Promise.reject(
        createCodedError(
          'mutation_ledger_full',
          operation
            ? `Too many ${operation} requests are in progress; retry shortly.`
            : 'Too many worktree creations are still in progress or within their retry retention window; retry shortly.',
          { effectsApplied: false }
        )
      )
    }
    let promise: Promise<T>
    try {
      promise = Promise.resolve(create())
    } catch (error) {
      return Promise.reject(error)
    }
    const entry: LedgerEntry = { fingerprint, promise, settledAt: null, timer: null }
    this.entries.set(key, entry)
    const drop = (): void => {
      clearEntryTimer(entry)
      if (this.entries.get(key) === entry) {
        this.entries.delete(key)
      }
    }
    void promise.then(() => {
      if (this.entries.get(key) !== entry) {
        return
      }
      entry.settledAt = performance.now()
      // Move to the back so eviction removes oldest-settled entries first.
      this.entries.delete(key)
      this.entries.set(key, entry)
      entry.timer = setTimeout(drop, this.ttlMs)
      unrefTimer(entry.timer)
    }, drop)
    return promise
  }

  dispose(): void {
    for (const entry of this.entries.values()) {
      clearEntryTimer(entry)
    }
    this.entries.clear()
  }

  private ensureCapacity(): boolean {
    if (this.entries.size < this.maxEntries) {
      return true
    }
    const now = performance.now()
    // Evict oldest settled entries past their minimum retention floor; never evict in-flight or protected entries.
    for (const [key, entry] of this.entries) {
      if (entry.settledAt === null || now - entry.settledAt < this.minRetentionMs) {
        continue
      }
      clearEntryTimer(entry)
      this.entries.delete(key)
      if (this.entries.size < this.maxEntries) {
        return true
      }
    }
    return false
  }
}
