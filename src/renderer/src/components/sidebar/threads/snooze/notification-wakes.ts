import type { useThreadHistory } from '../thread-history'
import { providerThreadKey, type SavedThread } from '../thread-record'

type Wake = { record: SavedThread; at: number; applied: boolean }
type History = ReturnType<typeof useThreadHistory>

function sameSnooze(row: SavedThread, prior: SavedThread): boolean {
  return (
    row.snoozeChangedAt === prior.snoozeChangedAt &&
    row.snoozedUntil === prior.snoozedUntil &&
    row.workspace === prior.workspace &&
    row.host === prior.host &&
    row.agent === prior.agent &&
    (!prior.provider || !row.provider || row.provider === prior.provider) &&
    (row.key === prior.key ||
      (!prior.chat && !row.chat && (row.boundPane ?? row.pane) === (prior.boundPane ?? prior.pane)))
  )
}

function wakeTarget(history: History, pane: string, prior: SavedThread) {
  const open = history.records.get(pane)
  if (open && sameSnooze(open, prior)) {
    return { pane, row: open }
  }
  // Closing a pane can release a pending provider-key migration at the same time as its save.
  const original = history.savedRows.get(prior.key) ?? prior
  const key = original.provider ? providerThreadKey(original) : original.key
  const closed = `history:${key}`
  const row = history.records.get(closed) ?? history.savedRecord(key)
  return row && sameSnooze(row, prior) ? { pane: closed, row } : undefined
}

/** A request can be answered before React publishes it, or while the initial save is pending. */
export function createNotificationWakes(current: () => History | undefined) {
  const pending = new Map<string, Wake>()
  function waking(pane: string, record: SavedThread) {
    const wake = pending.get(pane)
    return !!wake && sameSnooze(wake.record, record)
  }
  function flush() {
    if (!pending.size) {
      return
    }
    const history = current()
    if (!history) {
      pending.clear()
      return
    }
    const due = new Map<string, number>()
    for (const [pane, wake] of pending) {
      if (history.saving.has(wake.record.key)) {
        continue
      }
      const target = wakeTarget(history, pane, wake.record)
      if (!target) {
        pending.delete(pane)
      } else if (!wake.applied && history.canEdit(target.row.key)) {
        wake.applied = true
        due.set(target.pane, wake.at)
      }
    }
    if (due.size) {
      history.wake(due, new Map())
    }
  }
  function suppress(
    pane: string,
    record: SavedThread,
    quiet: boolean,
    at: number,
    learned?: SavedThread['snoozedWorkers']
  ) {
    const history = current()
    if (history?.records.get(pane) !== record || waking(pane, record)) {
      return false
    }
    if (!quiet) {
      pending.set(pane, { record, at, applied: false })
      flush()
    } else if (learned) {
      history.wake(new Map(), new Map([[pane, learned]]))
    }
    return quiet
  }
  return { flush, suppress, waking }
}
