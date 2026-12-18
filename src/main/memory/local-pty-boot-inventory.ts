import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../shared/concurrency/abort-signal-reason'
import {
  beforeDeadline,
  DEADLINE_PASSED,
  monotonicNow
} from '../../shared/concurrency/deadline-settle-notifier'
import { errorMessage } from '../../shared/errors/error-message'
import { getDaemonProvider } from '../daemon/providers/lifecycle/daemon-provider-state'
import {
  listRegisteredPtys,
  registeredPty,
  registerPty,
  unregisterPty,
  trackPtyRemovals,
  type PtyRegistration
} from './pty-registry'
import type { SessionInfo } from '../daemon/protocol/daemon-session-info'
import {
  getAllDaemonAdapters,
  type DaemonProvider
} from '../daemon/providers/lifecycle/daemon-provider-routing'

// Leave time in the boot budget for worktree verification and a fresh listing.
const ADAPTER_LIST_BUDGET_MS = 1_500

type DaemonInventory = {
  complete: boolean
  sessions: SessionInfo[]
}

export async function collectSessionInfos(
  provider: DaemonProvider,
  signal: AbortSignal,
  registerProvisional: (sessions: SessionInfo[]) => void,
  onLiveSessions?: () => void
): Promise<DaemonInventory> {
  const seen = new Map<string, SessionInfo>()
  const ambiguous = new Set<string>()
  const results = await Promise.all(
    getAllDaemonAdapters(provider).map(async (adapter) => {
      try {
        throwIfSignalAborted(signal)
        const sessions = await waitForPromiseWithSignal(
          beforeDeadline(adapter.listSessions(), monotonicNow() + ADAPTER_LIST_BUDGET_MS),
          signal
        )
        throwIfSignalAborted(signal)
        if (sessions === DEADLINE_PASSED) {
          return false
        }
        if (sessions.length && onLiveSessions) {
          onLiveSessions()
          onLiveSessions = undefined
        }
        if (sessions.length) {
          for (const info of sessions) {
            const prior = seen.get(info.sessionId)
            if (prior && (prior.incarnationId !== info.incarnationId || prior.pid !== info.pid)) {
              ambiguous.add(info.sessionId)
            }
            seen.set(info.sessionId, info)
          }
          // The other generations may still report a different shell for this ID.
          registerProvisional(sessions.map((row) => ({ ...row, pid: null, paneKey: undefined })))
        }
        return true
      } catch (error) {
        throwIfSignalAborted(signal)
        console.warn(
          '[memory] listSessions failed for one adapter during hydration:',
          errorMessage(error)
        )
        return false
      }
    })
  )
  return {
    complete: results.length > 0 && results.every(Boolean),
    sessions: [...seen.values()].filter((info) => !ambiguous.has(info.sessionId))
  }
}

// A live spawn or attach always replaces the registration object, even when the ID is reused.
export const bootRows = new WeakSet<PtyRegistration>()

export async function reconcileBootInventory(
  provider: DaemonProvider,
  signal: AbortSignal,
  verifiedRow: (info: SessionInfo) => PtyRegistration | undefined,
  exited: Map<string, SessionInfo>,
  onLive?: () => void
): Promise<DaemonInventory> {
  for (const prior of listRegisteredPtys()) {
    if (bootRows.has(prior) && (prior.pid !== null || prior.restoredPaneKey)) {
      const pending = { ...prior, pid: null, restoredPaneKey: undefined }
      bootRows.add(pending)
      registerPty(pending)
    }
  }
  let relisted = false
  for (;;) {
    const provisional = new Map<string, PtyRegistration>()
    const scan = trackPtyRemovals()
    const stage = (rows: SessionInfo[]) => {
      if (provider !== getDaemonProvider()) {
        return
      }
      for (const info of rows) {
        const id = info.sessionId
        const prior = registeredPty(id)
        if (scan.removed.has(id) || provisional.has(id) || (prior && !bootRows.has(prior))) {
          continue
        }
        const row = verifiedRow(info)
        if (row) {
          bootRows.add(row)
          registerPty(row)
          provisional.set(id, row)
        }
      }
    }
    let listing
    try {
      listing = await collectSessionInfos(provider, signal, stage, onLive)
      throwIfSignalAborted(signal)
    } finally {
      scan.dispose()
    }
    if (provider !== getDaemonProvider() || !listing.complete) {
      return listing
    }
    const invalidated = listing.sessions.filter((info) => scan.removed.has(info.sessionId))
    for (const info of invalidated) {
      exited.set(info.sessionId, info)
    }
    if (invalidated.length && !relisted) {
      relisted = true
      onLive = undefined
      continue
    }
    const retained = new Set<string>()
    for (const info of listing.sessions) {
      const id = info.sessionId
      const gone = exited.get(id)
      const original = provisional.get(id)
      if (
        !original ||
        registeredPty(id) !== original ||
        scan.removed.has(id) ||
        (gone &&
          (gone.incarnationId ? gone.incarnationId === info.incarnationId : gone.pid === info.pid))
      ) {
        continue
      }
      const row = verifiedRow(info)
      if (row) {
        retained.add(id)
        bootRows.add(row)
        registerPty(row)
      }
    }
    for (const row of listRegisteredPtys()) {
      if (bootRows.has(row) && !retained.has(row.ptyId)) {
        unregisterPty(row.ptyId)
      }
    }
    return { ...listing, complete: invalidated.length === 0 }
  }
}
