import { readJson, writeJson } from '../web-storage'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'

const PENDING_SHOW_BOTH_QUOTAS_KEY = 'orca.web.pendingStatusBarShowBothQuotas.v1'

type ShowBothQuotasUpdate = { statusBarShowBothQuotas?: boolean }

/** Durable unacknowledged Show-both-quotas write, so a supporting host's stale false cannot clobber a local opt-in an older host rejected. */
export function readPendingShowBothQuotas(): boolean | undefined {
  const pending = readJson<{ statusBarShowBothQuotas?: boolean }>(PENDING_SHOW_BOTH_QUOTAS_KEY, {})
  return typeof pending.statusBarShowBothQuotas === 'boolean'
    ? pending.statusBarShowBothQuotas
    : undefined
}

/** Queues the write before the host attempt; a failed attempt leaves it for replay. */
export function queuePendingShowBothQuotas(updates: ShowBothQuotasUpdate): void {
  if (updates.statusBarShowBothQuotas !== undefined) {
    writeJson(PENDING_SHOW_BOTH_QUOTAS_KEY, {
      statusBarShowBothQuotas: updates.statusBarShowBothQuotas === true
    })
  }
}

/** Clears the pending write only when it still holds the acknowledged value, preserving a newer edit made mid-request. */
export function acknowledgePendingShowBothQuotas(updates: ShowBothQuotasUpdate): void {
  if (
    updates.statusBarShowBothQuotas !== undefined &&
    readPendingShowBothQuotas() === (updates.statusBarShowBothQuotas === true)
  ) {
    window.localStorage.removeItem(PENDING_SHOW_BOTH_QUOTAS_KEY)
  }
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
  const pending = readPendingShowBothQuotas()
  if (pending === undefined || ui.statusBarShowBothQuotas === undefined) {
    return
  }
  try {
    await callRuntimeResult('ui.set', { statusBarShowBothQuotas: pending }, 15_000)
    acknowledgePendingShowBothQuotas({ statusBarShowBothQuotas: pending })
  } catch {
    // Still unacknowledged; hydration keeps the local value over the host's.
  }
  ui.statusBarShowBothQuotas = pending
}
