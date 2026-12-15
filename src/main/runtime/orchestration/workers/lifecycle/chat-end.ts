import {
  isOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../../shared/agent-session/identity/orca-session-address'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import { withCommittedMailEffects } from '../../db/committed-mail-effects'
import {
  clearFollowUpMail,
  type WorkerLineage,
  resolveWorkerLineage
} from '../../db/dispatch-context/worker-follow-up-lineage'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'
import { publishRetiredRuns } from '../../db/runs/retired-coordinator-runs'
import type { MailPointerRepointScheduler } from '../../mailbox/notifications/mail-pointer-repoint-scheduler'
import type { OrchestrationMailboxDeliveryTarget } from '../../mailbox/routing/mailbox-delivery-target'
import { resolveStructuredWorkerIdentityForRoot } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { senderIdentity } from '../reports/chat-end-sender'
import { retireChatMail, type Pending } from '../reports/chat-end-mail'
import {
  readWorkerPresence,
  nextWorkerPresence,
  writeWorkerPresence
} from '../../db/worker-presence/worker-presence-store'
import { storedReport, reconsiderWorkerRest } from '../turn-stops/worker-presence-report'
import type { WorkerTurnStopReportDeps } from '../turn-stops/worker-turn-stop-report'
import { armPendingGoneReportRetry } from './worker-exit-observation'

export type ChatEndDeps = {
  runtime: OrcaRuntimeService
  scheduler: MailPointerRepointScheduler
  reports: WorkerTurnStopReportDeps
  terminals: Pick<OrchestrationMailboxDeliveryTarget, 'resolveTerminal' | 'reachesOpenTerminal'>
}

export async function settleDeletedChat(
  deps: ChatEndDeps,
  root: string,
  ids: readonly string[],
  after?: () => Promise<void>
): Promise<void> {
  const { runtime, scheduler, reports } = deps
  let original: OrchestrationDb | undefined
  let pending: Map<string, Pending> | undefined
  const generations = new Map<string, number>()
  const attempt = async () => {
    const db = runtime.getExistingOrchestrationDb()
    if (!db || (original && db !== original)) {
      return false
    }
    original = db
    const result = withCommittedMailEffects(() =>
      runLifecycleWriteTransaction(db.db, 'end_chat', () =>
        settle(deps, db, root, ids, generations, pending)
      )
    )
    pending = result.pending
    publishRetiredRuns(db, result.changed)
    for (const id of ids) {
      runtime.forgetStructuredSessionMail(id)
    }
    for (const id of result.lost) {
      try {
        reconsiderWorkerRest(db, id, reports)
      } finally {
        armPendingGoneReportRetry(db, id, reports)
      }
    }
    result.publish()
    if (pending.size || result.stopping) {
      return true
    }
    await after?.()
    return false
  }
  try {
    if (!(await attempt())) {
      return
    }
  } catch (error) {
    console.warn('[orchestration] retrying deleted chat settlement', root, error)
  }
  scheduler.retryGoneReport(`chat:${root}`, attempt)
}

function settle(
  deps: ChatEndDeps,
  db: OrchestrationDb,
  root: string,
  ids: readonly string[],
  generations: Map<string, number>,
  retry?: Map<string, Pending>
) {
  const keys = ids.filter(isOrcaSessionId).map((orcaSessionId) => {
    const worker = resolveStructuredWorkerIdentityForRoot(orcaSessionId, db)
    return {
      orcaSessionId,
      terminalHandle: worker?.handle ?? null,
      paneKey: worker?.paneKey ?? null
    }
  })
  const addresses = new Set<string>(
    keys.flatMap((k) => [
      formatOrcaSessionAddress(k.orcaSessionId),
      ...(k.terminalHandle ? [k.terminalHandle] : [])
    ])
  )
  const owns = (h: string) =>
    !deps.reports.isWaitingForMail(h) && !deps.terminals.reachesOpenTerminal(h)
  const mailboxes = new Set([...addresses].filter(owns))
  const parked = new Set<string>()
  const lost = new Set<string>()
  const changed: string[] = []
  const lineages = new Map<string, WorkerLineage>()
  let stopping = false
  const candidates = new Set<string>()
  for (const key of keys) {
    const rows = db.db
      .prepare(`SELECT id FROM dispatch_contexts WHERE assignee_orca_session_id=?
        UNION SELECT id FROM dispatch_contexts WHERE assignee_handle IN (?, ?)`)
      .all(key.orcaSessionId, formatOrcaSessionAddress(key.orcaSessionId), key.terminalHandle)
    for (const row of rows) {
      candidates.add(String(row.id))
    }
  }
  for (const candidate of candidates) {
    const d = db.getDispatchContextById(candidate)
    if (
      !d ||
      db.getFederatedDispatch(d.id) ||
      (d.assignee_orca_session_id && !ids.includes(d.assignee_orca_session_id))
    ) {
      continue
    }
    const box = `dispatch:${d.id}`
    const worker = db.getWorkerDispatch(d.id)
    if (worker?.state === 'stopping' && worker.runtime_epoch === deps.runtime.getRuntimeId()) {
      stopping = true
      continue
    }
    const lineage = resolveWorkerLineage(db, d.id, undefined, lineages)
    if (lineage?.latest.id !== d.id) {
      continue
    }
    if (d.status === 'pending' || d.status === 'dispatched') {
      const released = db.abandonWorkerDispatch(d.id, deps.runtime.getRuntimeId(), 'chat deletion')
      if (
        released.disposition === 'context_only'
          ? released.releasedCurrentTask
          : released.disposition === 'abandoned' && !released.superseded
      ) {
        lost.add(d.id)
      }
    }
    if (!lost.has(d.id) && !owns(box)) {
      continue
    }
    mailboxes.add(box)
    if (worker?.state === 'stopped') {
      parked.add(box)
    } else if (d.follow_up_mail_at) {
      clearFollowUpMail(db, d.id)
    }
  }
  for (const key of keys) {
    const retired = db.unbindOtherRunsForCoordinator(key, '', (run) => {
      const session = currentRunCoordinatorOrcaSessionId(run)
      const box = `run:${run.id}`
      if (
        (session && !ids.includes(session)) ||
        (run.coordinator_handle && !addresses.has(run.coordinator_handle)) ||
        (!session && !run.coordinator_handle) ||
        db.getPeerRun(run.id) ||
        !owns(box)
      ) {
        return false
      }
      if (!generations.has(run.id)) {
        generations.set(run.id, run.consumer_generation)
      }
      return generations.get(run.id) === run.consumer_generation
    })
    changed.push(...retired)
    for (const box of retired) {
      if (box.startsWith('run:')) {
        mailboxes.add(box)
      }
    }
  }
  const exact = new Map<string, Set<string>>()
  const unbound = (box: string, generation?: number) => {
    const run = db.getRunRaw(box.slice(4))
    return (
      run &&
      !run.coordinator_handle &&
      !run.coordinator_pane_key &&
      !currentRunCoordinatorOrcaSessionId(run) &&
      !db.getPeerRun(run.id) &&
      owns(box) &&
      (generation === undefined || generation === run.consumer_generation)
    )
  }
  for (const [box, held] of retry ?? []) {
    if (box.startsWith('run:') && unbound(box, held.generation)) {
      exact.set(box, held.ids)
    }
  }
  for (const id of ids) {
    for (const box of db.getStructuredMailSendMailboxesForSession(id)) {
      if (box.startsWith('run:') && !mailboxes.has(box) && unbound(box) && !retry) {
        exact.set(
          box,
          new Set(
            db
              .getStructuredMailSends(box)
              .filter((r) => ids.includes(r.session_id))
              .map((r) => r.message_id)
          )
        )
      }
    }
  }
  const parents = new Map<string, string>()
  for (const id of lost) {
    const box = dispatchReportMailbox(db, db.getDispatchContextById(id)!)
    parents.set(senderIdentity(deps, db, box) ?? box, id)
  }
  const result = retireChatMail({ deps, db, root, ids, mailboxes, parked, exact, parents, retry })
  for (const id of lost) {
    recordDeletedWorker(db, id, `orca_session_id:${root}`, result.counts.get(id) ?? 0)
  }
  return { ...result, lost, changed, stopping }
}

/** Record an assignment lost at deletion alongside the abandonment and its unread mail. */
function recordDeletedWorker(db: OrchestrationDb, id: string, from: string, count: number): void {
  const cause = count
    ? `its chat was deleted with ${count} of your messages pending`
    : 'its chat was deleted'
  writeWorkerPresence(
    db,
    id,
    nextWorkerPresence(readWorkerPresence(db, id), {
      presence: 'gone',
      fence: `deleted:${id}`,
      report: storedReport(
        { reason: 'lost', from, cause, lastOutput: undefined, settled: 'failed' },
        { legacyStopKey: 'gone' }
      )
    })
  )
}
