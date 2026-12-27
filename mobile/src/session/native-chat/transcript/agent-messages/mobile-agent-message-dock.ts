import type { AgentMessageSender } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import type { WorkerDockEntry } from '../../../../../../src/shared/orchestration/dock/worker-dock'
import {
  isWorkerMailSender,
  workerDockActivityBadge,
  type WorkerActivityBadge
} from '../../../../../../src/shared/orchestration/workers/worker-activity-badge'

const EMPTY_DOCK: readonly WorkerDockEntry[] = []
/** The listener key of a worker that mails from its chat or terminal, matched by pane. */
export const DOCK_BY_PANE = 'pane'

/** `waiting`: stopped, with no open question to its coordinator. */
export type MobileAgentMailBadge = WorkerActivityBadge | 'waiting'

export function mobileDockMailBadge(row: WorkerDockEntry): MobileAgentMailBadge | null {
  // The host sends `waiting` for an open question; `coordinator` is any other stop.
  return row.state === 'coordinator' ? 'waiting' : workerDockActivityBadge(row)
}

export function dockSenderKey(
  sender: AgentMessageSender | undefined,
  dispatchId: string | undefined
): string | undefined {
  if (dispatchId) {
    return `dispatch:${dispatchId}`
  }
  if (sender?.party.address.startsWith('dispatch:')) {
    return sender.party.address
  }
  return isWorkerMailSender(sender) ? DOCK_BY_PANE : undefined
}

/** The chat's worker dock as its mail rows read it: a row wakes only when its worker changes. */
export function createMobileAgentMessageDock() {
  let byDispatch = new Map<string, WorkerDockEntry>()
  let byPane = new Map<string, WorkerDockEntry>()
  const listeners = new Map<string, Set<() => void>>()
  const wake = (key: string) => listeners.get(key)?.forEach((notify) => notify())

  return {
    row: (key: string) => byDispatch.get(key),
    rowAtPane: (paneKey: string) => byPane.get(paneKey),
    update(rows: readonly WorkerDockEntry[] = EMPTY_DOCK) {
      const previous = byDispatch
      byDispatch = new Map()
      byPane = new Map()
      for (const row of rows) {
        if (row.kind !== 'worker') {
          continue
        }
        byDispatch.set(`dispatch:${row.dispatchId}`, row)
        // A reused chat's pane answers for its newest worker.
        const held = row.paneKey ? byPane.get(row.paneKey) : undefined
        if (row.paneKey && (row.startedAt ?? 0) >= (held?.startedAt ?? 0)) {
          byPane.set(row.paneKey, row)
        }
      }
      let panesChanged = false
      for (const key of new Set([...previous.keys(), ...byDispatch.keys()])) {
        const before = previous.get(key)
        const after = byDispatch.get(key)
        if (before?.state !== after?.state) {
          wake(key)
          panesChanged = true
        } else if (before?.paneKey !== after?.paneKey) {
          panesChanged = true
        }
      }
      if (panesChanged) {
        wake(DOCK_BY_PANE)
      }
    },
    subscribe(key: string, notify: () => void) {
      const held = listeners.get(key) ?? new Set()
      held.add(notify)
      listeners.set(key, held)
      return () => {
        if (held.delete(notify) && held.size === 0) {
          listeners.delete(key)
        }
      }
    }
  }
}
