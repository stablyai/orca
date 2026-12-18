import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../../shared/agent-session/identity/orca-session-address'
import { workerApprovalLapsesAt } from '../../../../shared/orchestration/approvals/worker-approval-payload'
import {
  workerDockRunning,
  type WorkerDockSnapshot
} from '../../../../shared/orchestration/dock/worker-dock'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { createCanonicalOrcaSessionResolver } from '../addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../addressing/session-lineage/structured-session-lineage'
import { workerApprovalSources } from '../crew/runtime-crew-read-model'
import { subscribeWorkerApprovalReports } from '../crew/worker-approval-stream'
import type { OrchestrationDb } from '../db/orchestration-db'
import { workerTabActiveSources } from '../db/worker-dock-eligibility'
import { workerDockActivitySource } from './worker-dock-activity'
import { workerDockElsewhereActivitySource } from './worker-dock-elsewhere-activity'
import { subscribeWorkerDock } from './worker-dock-stream'

/** Follow the root, never a particular tab that /clear may retire. */
function watchSource(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  root: OrcaSessionId,
  changed: (activity?: AgentSessionStatusSummary['workerTabActivity']) => void,
  retryApprovals: (read: () => void) => () => void,
  onExpiry: () => void
): (() => void) | undefined {
  const party = formatOrcaSessionAddress(root)
  let snapshot: WorkerDockSnapshot | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  let cancelReadRetry: (() => void) | undefined
  const approvals = new Map<string, number>()
  const publish = () => {
    clearTimeout(expiry)
    if (!snapshot || snapshot.unavailable) {
      changed()
      return
    }
    const now = Date.now()
    let next = Infinity
    let running = false
    let waiting = false
    for (const row of snapshot.identities) {
      // The chip labels an open approval ahead of activity, except during Stop or after settlement.
      const until = approvals.get(row.dispatchId)
      if (
        until &&
        until > now &&
        !row.settlement &&
        row.state !== 'stopping' &&
        row.state !== 'saving' &&
        row.state !== 'failed'
      ) {
        next = Math.min(next, until)
        waiting = true
      } else if (workerDockRunning(row.state)) {
        running = true
      }
    }
    if (Number.isFinite(next)) {
      expiry = setTimeout(publish, next - now)
      expiry.unref()
    }
    changed(
      waiting ? (running ? 'running-and-needs-you' : 'needs-you') : running ? 'running' : undefined
    )
  }
  const stopApprovals = subscribeWorkerApprovalReports(
    workerApprovalSources(runtime, party),
    (rows) => {
      cancelReadRetry?.()
      cancelReadRetry = undefined
      approvals.clear()
      for (const { approval } of rows) {
        if (approval.state === 'open') {
          const id = approval.worker.dispatchId
          approvals.set(id, Math.max(approvals.get(id) ?? 0, workerApprovalLapsesAt(approval)))
        }
      }
      return publish
    },
    'required',
    (read) => {
      // Keep following the dock and the existing approval deadlines while the read retries.
      cancelReadRetry = retryApprovals(read)
    }
  )
  try {
    const stop = subscribeWorkerDock(
      db,
      party,
      (value) => {
        // Both unknown starts and stops look unavailable. Recheck before publishing a first
        // snapshot that may have lost its only eligible start since the batched index read.
        if (
          !snapshot &&
          !value.hasUnverifiedWorkers &&
          value.identities.every((row) => row.settlement || row.state === 'unavailable') &&
          !workerTabActiveSources(db, [root]).has(root)
        ) {
          return
        }
        // A start_unknown row can age out without a write, even while other dock rows remain.
        const deadline = snapshot?.nextExpiry
        snapshot = value
        publish()
        if (deadline !== undefined && deadline <= Date.now() && !value.unavailable) {
          onExpiry()
        }
      },
      workerDockActivitySource(db, party, runtime),
      false,
      true,
      workerDockElsewhereActivitySource(db, root, runtime)
    )
    const dispose = () => {
      clearTimeout(expiry)
      cancelReadRetry?.()
      stop()
      stopApprovals()
    }
    if (!snapshot) {
      dispose()
      return
    }
    return dispose
  } catch (error) {
    clearTimeout(expiry)
    stopApprovals()
    throw error
  }
}

type Source = {
  root: OrcaSessionId
  sessions: Set<OrcaSessionId>
  activity?: AgentSessionStatusSummary['workerTabActivity']
  stop?: () => void
}

/** One index per desktop status stream. Only sources with unsettled work need live activity. */
export function watchWorkerTabs(runtime: OrcaRuntimeService, notify: (sessionId: string) => void) {
  const byRoot = new Map<string, Source>()
  const bySession = new Map<string, Source>()
  let db: OrchestrationDb | null | undefined
  // A failed delivery must not interrupt another session's refresh or database cleanup.
  const notifySession = (id: string) => {
    try {
      notify(id)
    } catch (error) {
      console.warn('[orchestration] publishing worker tab activity failed', error)
    }
  }
  // Retry failed roots together. Healthy and idle chats never poll.
  const pending = new Set<string>()
  const pendingReads = new Set<() => void>()
  let retry: ReturnType<typeof setTimeout> | undefined
  let delay = 500
  const cancelRetry = () => {
    clearTimeout(retry)
    retry = undefined
    delay = 500
    pending.clear()
    pendingReads.clear()
  }
  const scheduleRetry = () => {
    if (!pending.size && !pendingReads.size) {
      cancelRetry()
    } else if (!retry) {
      retry = setTimeout(() => {
        retry = undefined
        delay = Math.min(delay * 2, 5000)
        pendingReads.forEach((read) => read())
        refresh([...pending])
      }, delay)
      retry.unref()
    }
  }
  const retryApprovals = (read: () => void) => {
    pendingReads.add(read)
    scheduleRetry()
    return () => {
      pendingReads.delete(read)
      scheduleRetry()
    }
  }
  const refresh = (roots: readonly string[], initial = false) => {
    if (!roots.length) {
      return
    }
    let active: Set<string> | null
    try {
      active = db ? workerTabActiveSources(db, roots) : null
    } catch (error) {
      console.warn('[orchestration] reading chat tab activity failed', error)
      roots.forEach((root) => pending.add(root))
      scheduleRetry()
      return
    }
    for (const root of roots) {
      pending.delete(root)
      const source = byRoot.get(root)
      if (!source) {
        continue
      }
      const before = source.activity
      try {
        if (!db || !active?.has(root)) {
          source.stop?.()
          source.stop = undefined
          source.activity = undefined
        } else if (!source.stop) {
          const changed = (activity?: Source['activity']) => {
            if (activity !== source.activity) {
              source.activity = activity
              // The synchronous first read is sent below, after cleanup has been registered.
              if (source.stop) {
                source.sessions.forEach(notifySession)
              }
            }
          }
          const onExpiry = () => refresh([root])
          source.stop = watchSource(runtime, db, source.root, changed, retryApprovals, onExpiry)
        }
      } catch (error) {
        source.activity = undefined
        pending.add(root)
        console.warn('[orchestration] watching a chat source failed', error)
      }
      if (!initial && source.activity !== before) {
        source.sessions.forEach(notifySession)
      }
    }
    scheduleRetry()
  }
  const unsubscribe = runtime.watchWorkerDockSources((current, roots) => {
    if (current !== db) {
      cancelRetry()
      for (const source of byRoot.values()) {
        source.stop?.()
        source.stop = undefined
        if (source.activity) {
          source.activity = undefined
          source.sessions.forEach(notifySession)
        }
      }
      db = current
      refresh([...byRoot.keys()])
    } else if (roots) {
      refresh(roots.filter((root) => byRoot.has(root)))
    }
  })
  return {
    add(ids: readonly string[]) {
      const added: string[] = []
      let resolveRoot: ReturnType<typeof createCanonicalOrcaSessionResolver> | undefined
      for (const id of ids) {
        if (bySession.has(id) || !isOrcaSessionId(id)) {
          continue
        }
        if (db === undefined) {
          try {
            db = runtime.getExistingOrchestrationDb()
          } catch (error) {
            // A later binding wakes every root. A failed dock read must not drop the chat snapshot.
            db = null
            console.warn('[orchestration] opening chat tab activity failed', error)
          }
        }
        resolveRoot ??= createCanonicalOrcaSessionResolver(readAgentSessionRecordStore())
        const root = resolveRoot(id)
        let source = byRoot.get(root)
        if (!source) {
          source = { root, sessions: new Set() }
          byRoot.set(root, source)
          added.push(root)
        }
        bySession.set(id, source)
        source.sessions.add(id)
      }
      refresh(added, true)
    },
    remove(ids: readonly string[]) {
      for (const id of ids) {
        const source = bySession.get(id)
        if (!source || !isOrcaSessionId(id)) {
          continue
        }
        bySession.delete(id)
        source.sessions.delete(id)
        if (!source.sessions.size) {
          source.stop?.()
          byRoot.delete(source.root)
          pending.delete(source.root)
        }
      }
      scheduleRetry()
    },
    activity: (id: string) => bySession.get(id)?.activity,
    close() {
      unsubscribe()
      cancelRetry()
      for (const source of byRoot.values()) {
        source.stop?.()
      }
      byRoot.clear()
      bySession.clear()
    }
  }
}
