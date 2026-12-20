import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import type { PairedUiState } from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import { readJson, writeJson } from '../web-storage'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

const PENDING_SHOW_BOTH_QUOTAS_KEY = 'orca.web.pendingStatusBarShowBothQuotas.v1'
function headKey(environmentId?: string | null): string {
  return `orca.web.showBothQuotasHead.v2.${JSON.stringify(environmentId ?? null)}`
}

type ShowBothQuotasUpdate = { statusBarShowBothQuotas?: boolean }
type PendingShowBothQuotas = {
  statusBarShowBothQuotas: boolean
  writeId?: string
  environmentId?: string | null
}
function pendingKey(id: string | null): string {
  return id ? `${PENDING_SHOW_BOTH_QUOTAS_KEY}.${id}` : PENDING_SHOW_BOTH_QUOTAS_KEY
}

function wasAcknowledged(entry: PendingShowBothQuotas): boolean {
  const head = readHead(entry.environmentId)?.writeId ?? null
  return (!head || head === entry.writeId) && !window.localStorage.getItem(pendingKey(head))
}

function readHead(environmentId?: string | null) {
  const head = readJson<{ writeId?: unknown; value?: unknown }>(headKey(environmentId), {})
  return typeof head.writeId === 'string' && typeof head.value === 'boolean'
    ? { writeId: head.writeId, value: head.value }
    : undefined
}

/** Reads the durable pending entry, including the per-write identifier when one was stored. */
export function readPendingShowBothQuotasEntry(
  environmentId?: string,
  head = readHead(environmentId)?.writeId ?? null
): PendingShowBothQuotas | undefined {
  const pending = readJson<{
    statusBarShowBothQuotas?: boolean
    writeId?: unknown
    environmentId?: unknown
  }>(pendingKey(head), {})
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
  const entry = readPendingShowBothQuotasEntry(environmentId)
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
  const writeId = createNonSecureContextUuid()
  const previous = readHead(environmentId)?.writeId ?? null
  // Publish only after the payload exists. Acknowledgments never mutate the shared pointer.
  writeJson(pendingKey(writeId), {
    statusBarShowBothQuotas: updates.statusBarShowBothQuotas === true,
    writeId,
    environmentId: environmentId ?? null
  })
  writeJson(headKey(environmentId), { writeId, value: updates.statusBarShowBothQuotas })
  if (previous) {
    window.localStorage.removeItem(pendingKey(previous))
  }
  return writeId
}

/** Clears the pending write only when it is the acknowledged write itself, preserving a newer edit made mid-request. */
export function acknowledgePendingShowBothQuotas(
  updates: ShowBothQuotasUpdate,
  writeId?: string,
  environmentId?: string
): boolean {
  if (updates.statusBarShowBothQuotas === undefined) {
    return false
  }
  const head = readHead(environmentId)?.writeId ?? null
  const entry = readPendingShowBothQuotasEntry(environmentId, head)
  if (
    !entry ||
    entry.environmentId !== (environmentId ?? null) ||
    entry.statusBarShowBothQuotas !== (updates.statusBarShowBothQuotas === true) ||
    entry.writeId !== writeId
  ) {
    return false
  }
  window.localStorage.removeItem(pendingKey(head))
  return head === (readHead(environmentId)?.writeId ?? null)
}

/** Keeps an unacknowledged local write until replayed, including on older hosts. */
export function applyPendingShowBothQuotas(
  next: { statusBarShowBothQuotas?: boolean },
  environmentId: string | undefined
): void {
  const pending = readPendingShowBothQuotas(environmentId)
  if (pending !== undefined) {
    next.statusBarShowBothQuotas = pending
  }
}

/** Replays a queued write once the host proves support by carrying the field, then reflects it into the incoming state. */
export async function replayPendingShowBothQuotas(
  ui: { statusBarShowBothQuotas?: boolean },
  environmentId: string | undefined
): Promise<void> {
  const entry = readPendingShowBothQuotasEntry(environmentId)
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
      entry.writeId,
      environmentId
    )
  } catch {
    // Still unacknowledged; hydration keeps the local value over the host's.
  }
  const current = readPendingShowBothQuotasEntry(environmentId)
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
  if (isOwnEntry || (!current && wasAcknowledged(entry))) {
    ui.statusBarShowBothQuotas = entry.statusBarShowBothQuotas
  }
}

export function captureQuotaState(environmentId: string | undefined, initial: PersistedUIState) {
  const generation = readHead(environmentId)?.writeId
  const pendingAtStart = readPendingShowBothQuotas(environmentId)
  return (
    hostUI: PairedUiState,
    latest: PersistedUIState,
    beforeReplay?: PersistedUIState
  ): PairedUiState => {
    const incoming = { ...hostUI }
    if (beforeReplay) {
      const before: Record<string, unknown> = beforeReplay
      const after: Record<string, unknown> = latest
      const snapshot: Record<string, unknown> = incoming
      for (const key of Object.keys(snapshot)) {
        if (
          key !== 'statusBarShowBothQuotas' &&
          JSON.stringify(before[key]) !== JSON.stringify(after[key])
        ) {
          delete snapshot[key]
        }
      }
    }
    const current = readHead(environmentId)
    if (current && current.writeId !== generation) {
      incoming.statusBarShowBothQuotas = current.value
    } else if (pendingAtStart !== undefined) {
      incoming.statusBarShowBothQuotas = pendingAtStart
    } else if (
      environmentId === undefined &&
      latest.statusBarShowBothQuotas !== initial.statusBarShowBothQuotas
    ) {
      incoming.statusBarShowBothQuotas = latest.statusBarShowBothQuotas
    }
    return incoming
  }
}
