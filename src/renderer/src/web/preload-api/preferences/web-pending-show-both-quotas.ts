import { readJson, writeJson } from '../web-storage'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

const PENDING_SHOW_BOTH_QUOTAS_KEY = 'orca.web.pendingStatusBarShowBothQuotas.v1'

type ShowBothQuotasUpdate = { statusBarShowBothQuotas?: boolean }
type PendingShowBothQuotas = { statusBarShowBothQuotas: boolean; writeId?: string }

let pendingWriteGeneration = 0
let writeSequence = 0

function createWriteId(): string {
  writeSequence += 1
  return `${writeSequence}-${createNonSecureContextUuid()}`
}

/** Increments on every queued write so an in-flight hydration can detect a newer toggle. */
export function getPendingShowBothQuotasWriteGeneration(): number {
  return pendingWriteGeneration
}

/** Reads the durable pending entry, including the per-write identifier when one was stored. */
export function readPendingShowBothQuotasEntry(): PendingShowBothQuotas | undefined {
  const pending = readJson<{ statusBarShowBothQuotas?: boolean; writeId?: unknown }>(
    PENDING_SHOW_BOTH_QUOTAS_KEY,
    {}
  )
  if (typeof pending.statusBarShowBothQuotas !== 'boolean') {
    return undefined
  }
  return {
    statusBarShowBothQuotas: pending.statusBarShowBothQuotas,
    writeId: typeof pending.writeId === 'string' && pending.writeId ? pending.writeId : undefined
  }
}

/** Durable unacknowledged Show-both-quotas write, so a supporting host's stale false cannot clobber a local opt-in an older host rejected. */
export function readPendingShowBothQuotas(): boolean | undefined {
  return readPendingShowBothQuotasEntry()?.statusBarShowBothQuotas
}

/** Queues the write before the host attempt; a failed attempt leaves it for replay. Returns its per-write identifier. */
export function queuePendingShowBothQuotas(updates: ShowBothQuotasUpdate): string | undefined {
  if (updates.statusBarShowBothQuotas === undefined) {
    return undefined
  }
  const writeId = createWriteId()
  pendingWriteGeneration += 1
  writeJson(PENDING_SHOW_BOTH_QUOTAS_KEY, {
    statusBarShowBothQuotas: updates.statusBarShowBothQuotas === true,
    writeId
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
  return true
}

/** Keeps an unacknowledged local write over a supporting host's explicit value until replayed. */
export function applyPendingShowBothQuotas(
  next: { statusBarShowBothQuotas?: boolean },
  incoming: { statusBarShowBothQuotas?: boolean }
): void {
  const pending = readPendingShowBothQuotas()
  if (pending !== undefined && incoming.statusBarShowBothQuotas !== undefined) {
    next.statusBarShowBothQuotas = pending
  }
}

/** Replays a queued write once the host proves support by carrying the field, then reflects it into the incoming state. */
export async function replayPendingShowBothQuotas(ui: {
  statusBarShowBothQuotas?: boolean
}): Promise<void> {
  const entry = readPendingShowBothQuotasEntry()
  if (!entry || ui.statusBarShowBothQuotas === undefined) {
    return
  }
  let acknowledged = false
  try {
    await callRuntimeResult(
      'ui.set',
      { statusBarShowBothQuotas: entry.statusBarShowBothQuotas },
      15_000
    )
    acknowledged = acknowledgePendingShowBothQuotas(
      { statusBarShowBothQuotas: entry.statusBarShowBothQuotas },
      entry.writeId
    )
  } catch {
    // Still unacknowledged; hydration keeps the local value over the host's.
  }
  if (acknowledged) {
    ui.statusBarShowBothQuotas = entry.statusBarShowBothQuotas
    return
  }
  // Why: a newer toggle may have replaced or cleared the entry during the await; only its own entry may be reflected.
  const current = readPendingShowBothQuotasEntry()
  if (
    current !== undefined &&
    current.writeId === entry.writeId &&
    current.statusBarShowBothQuotas === entry.statusBarShowBothQuotas
  ) {
    ui.statusBarShowBothQuotas = entry.statusBarShowBothQuotas
  }
}
