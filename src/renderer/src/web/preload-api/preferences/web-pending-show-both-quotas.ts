import { readJson, writeJson } from '../web-storage'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

const PENDING_SHOW_BOTH_QUOTAS_KEY = 'orca.web.pendingStatusBarShowBothQuotas.v1'
const WRITE_STATE_SHOW_BOTH_QUOTAS_KEY = 'orca.web.statusBarShowBothQuotasWriteState.v1'

type ShowBothQuotasUpdate = { statusBarShowBothQuotas?: boolean }
type PendingShowBothQuotas = {
  statusBarShowBothQuotas: boolean
  writeId?: string
  environmentId?: string | null
}
type ShowBothQuotasWriteState = {
  generation: number
  lastWriteId?: string
  lastAcknowledgedWriteId?: string
  lastAcknowledgedValue?: boolean
}

let pendingWriteGeneration = 0
let writeSequence = 0

function readShowBothQuotasWriteState(): ShowBothQuotasWriteState {
  const stored = readJson<Partial<ShowBothQuotasWriteState>>(WRITE_STATE_SHOW_BOTH_QUOTAS_KEY, {})
  return {
    generation:
      typeof stored.generation === 'number' && Number.isFinite(stored.generation)
        ? stored.generation
        : 0,
    lastWriteId:
      typeof stored.lastWriteId === 'string' && stored.lastWriteId ? stored.lastWriteId : undefined,
    lastAcknowledgedWriteId:
      typeof stored.lastAcknowledgedWriteId === 'string' && stored.lastAcknowledgedWriteId
        ? stored.lastAcknowledgedWriteId
        : undefined,
    lastAcknowledgedValue:
      typeof stored.lastAcknowledgedValue === 'boolean' ? stored.lastAcknowledgedValue : undefined
  }
}

function writeShowBothQuotasWriteState(state: ShowBothQuotasWriteState): void {
  pendingWriteGeneration = Math.max(pendingWriteGeneration, state.generation)
  writeJson(WRITE_STATE_SHOW_BOTH_QUOTAS_KEY, state)
}

function wasAcknowledged(entry: PendingShowBothQuotas): boolean {
  const state = readShowBothQuotasWriteState()
  if (entry.writeId) {
    return state.lastAcknowledgedWriteId === entry.writeId
  }
  return state.lastAcknowledgedValue === entry.statusBarShowBothQuotas
}

function createWriteId(): string {
  writeSequence += 1
  return `${writeSequence}-${createNonSecureContextUuid()}`
}

/** Shared generation survives acknowledgement so another tab's toggle is visible to an in-flight hydration. */
export function getPendingShowBothQuotasWriteGeneration(): string {
  const state = readShowBothQuotasWriteState()
  return `${Math.max(pendingWriteGeneration, state.generation)}:${state.lastWriteId ?? ''}`
}

/** Reads the durable pending entry, including the per-write identifier when one was stored. */
export function readPendingShowBothQuotasEntry(): PendingShowBothQuotas | undefined {
  const pending = readJson<{
    statusBarShowBothQuotas?: boolean
    writeId?: unknown
    environmentId?: unknown
  }>(PENDING_SHOW_BOTH_QUOTAS_KEY, {})
  if (typeof pending.statusBarShowBothQuotas !== 'boolean') {
    return undefined
  }
  return {
    statusBarShowBothQuotas: pending.statusBarShowBothQuotas,
    writeId: typeof pending.writeId === 'string' && pending.writeId ? pending.writeId : undefined,
    environmentId:
      typeof pending.environmentId === 'string' || pending.environmentId === null
        ? pending.environmentId
        : undefined
  }
}

/** Durable unacknowledged Show-both-quotas write, so a supporting host's stale false cannot clobber a local opt-in an older host rejected. */
export function readPendingShowBothQuotas(environmentId: string | undefined): boolean | undefined {
  const entry = readPendingShowBothQuotasEntry()
  return entry?.environmentId !== undefined && entry.environmentId === (environmentId ?? null)
    ? entry.statusBarShowBothQuotas
    : undefined
}

/** Queues the write before the host attempt; a failed attempt leaves it for replay. Returns its per-write identifier. */
export function queuePendingShowBothQuotas(
  updates: ShowBothQuotasUpdate,
  environmentId: string | undefined
): string | undefined {
  if (updates.statusBarShowBothQuotas === undefined) {
    return undefined
  }
  const writeId = createWriteId()
  const state = readShowBothQuotasWriteState()
  const generation = Math.max(pendingWriteGeneration, state.generation) + 1
  // Why first: another tab finishing hydration after this must see the bump even while the write is still pending.
  writeShowBothQuotasWriteState({ ...state, generation, lastWriteId: writeId })
  writeJson(PENDING_SHOW_BOTH_QUOTAS_KEY, {
    statusBarShowBothQuotas: updates.statusBarShowBothQuotas === true,
    writeId,
    environmentId: environmentId ?? null
  })
  return writeId
}

/** Clears the pending write only when it is the acknowledged write itself, preserving a newer edit made mid-request. */
export function acknowledgePendingShowBothQuotas(
  updates: ShowBothQuotasUpdate,
  writeId?: string
): boolean {
  if (updates.statusBarShowBothQuotas === undefined) {
    return false
  }
  const entry = readPendingShowBothQuotasEntry()
  if (
    !entry ||
    entry.statusBarShowBothQuotas !== (updates.statusBarShowBothQuotas === true) ||
    entry.writeId !== writeId
  ) {
    return false
  }
  window.localStorage.removeItem(PENDING_SHOW_BOTH_QUOTAS_KEY)
  const state = readShowBothQuotasWriteState()
  writeShowBothQuotasWriteState({
    ...state,
    lastAcknowledgedWriteId: writeId,
    lastAcknowledgedValue: updates.statusBarShowBothQuotas === true
  })
  return true
}

/** Keeps an unacknowledged local write over a supporting host's explicit value until replayed. */
export function applyPendingShowBothQuotas(
  next: { statusBarShowBothQuotas?: boolean },
  incoming: { statusBarShowBothQuotas?: boolean },
  environmentId: string | undefined
): void {
  const pending = readPendingShowBothQuotas(environmentId)
  if (pending !== undefined && incoming.statusBarShowBothQuotas !== undefined) {
    next.statusBarShowBothQuotas = pending
  }
}

/** Replays a queued write once the host proves support by carrying the field, then reflects it into the incoming state. */
export async function replayPendingShowBothQuotas(
  ui: { statusBarShowBothQuotas?: boolean },
  environmentId: string | undefined
): Promise<void> {
  const entry = readPendingShowBothQuotasEntry()
  if (
    !entry ||
    entry.environmentId === undefined ||
    entry.environmentId !== (environmentId ?? null) ||
    ui.statusBarShowBothQuotas === undefined
  ) {
    return
  }
  let acknowledged = false
  let hostWriteSucceeded = false
  try {
    await callRuntimeResult(
      'ui.set',
      { statusBarShowBothQuotas: entry.statusBarShowBothQuotas },
      15_000
    )
    hostWriteSucceeded = true
    acknowledged = acknowledgePendingShowBothQuotas(
      { statusBarShowBothQuotas: entry.statusBarShowBothQuotas },
      entry.writeId
    )
  } catch {
    // Still unacknowledged; hydration keeps the local value over the host's.
  }
  const current = readPendingShowBothQuotasEntry()
  const isOwnEntry =
    current !== undefined &&
    current.writeId === entry.writeId &&
    current.statusBarShowBothQuotas === entry.statusBarShowBothQuotas
  if (hostWriteSucceeded) {
    // Why: an overlapping replay may have removed the entry first; success is tracked separately, but a newer pending write still supersedes this replay.
    if (!current || isOwnEntry) {
      if (acknowledged || wasAcknowledged(entry)) {
        ui.statusBarShowBothQuotas = entry.statusBarShowBothQuotas
      }
    }
    return
  }
  // Why: a newer toggle may have replaced or cleared the entry during the await; only its own entry may be reflected.
  if (isOwnEntry) {
    ui.statusBarShowBothQuotas = entry.statusBarShowBothQuotas
  }
}
