// Connection-migration and CLI timeout retries reuse clientMutationId to avoid duplicate workspaces.
import { createHash } from 'node:crypto'

export const WORKTREE_CREATE_RESULT_TTL_MS = 5 * 60_000
export const MAX_WORKTREE_CREATE_IDEMPOTENCY_ENTRIES = 256

type LedgerEntry = {
  fingerprint: string
  promise: Promise<unknown>
  settled: boolean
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

function hashPayload(payload: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(payload)))
    .digest('hex')
}

function worktreeCreateMutationScope(
  operation: 'worktree.create' | 'agent.launch',
  pairedDeviceId?: string
): string {
  return `${pairedDeviceId ? `device:${pairedDeviceId}` : 'local'}:${operation}`
}

/** Exclude ephemeral caller-shell metadata so retrying from another terminal still matches. */
function worktreeCreateFingerprintPayload(
  params: Record<string, unknown>
): Record<string, unknown> {
  const {
    clientMutationId: _mutationId,
    creationId: _creationId,
    cliProvenanceRequest: _cliProvenance,
    callerTerminalHandle: _callerTerminalHandle,
    callerAgentSessionId: _callerAgentSessionId,
    ...semantic
  } = params
  return semantic
}

export type WorktreeCreateDedupeOptions = {
  scope: string
  clientMutationId: string | undefined
  payload: unknown
}

export function worktreeCreateDedupeOptions(
  params: Record<string, unknown> & { clientMutationId?: string },
  pairedDeviceId?: string
): WorktreeCreateDedupeOptions {
  return {
    scope: worktreeCreateMutationScope('worktree.create', pairedDeviceId),
    clientMutationId: params.clientMutationId,
    payload: worktreeCreateFingerprintPayload(params)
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
    scope: worktreeCreateMutationScope('agent.launch', pairedDeviceId),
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

  constructor(
    private readonly ttlMs = WORKTREE_CREATE_RESULT_TTL_MS,
    private readonly maxEntries = MAX_WORKTREE_CREATE_IDEMPOTENCY_ENTRIES
  ) {}

  get size(): number {
    return this.entries.size
  }

  run<T>(options: WorktreeCreateDedupeOptions, create: () => Promise<T>): Promise<T> {
    const { scope, clientMutationId, payload } = options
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
            `Worktree create request ${clientMutationId} was already used with different parameters. Retry with the exact original parameters, or omit --retry-request to start a new create.`,
            { effectsApplied: false, requestId: clientMutationId }
          )
        )
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Key scopes each operation type, so matching keys share result type T.
      return existing.promise as Promise<T>
    }
    if (!this.ensureCapacity()) {
      return Promise.reject(
        createCodedError(
          'mutation_ledger_full',
          'Too many worktree creations are still in progress; retry after they settle.',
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
    const entry: LedgerEntry = { fingerprint, promise, settled: false, timer: null }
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
      entry.settled = true
      entry.timer = setTimeout(drop, this.ttlMs)
      entry.timer.unref?.()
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
    // Evict oldest settled entries first; never evict an in-flight create.
    for (const [key, entry] of this.entries) {
      if (!entry.settled) {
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
