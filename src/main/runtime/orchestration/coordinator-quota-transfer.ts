import { createHash } from 'node:crypto'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { AgentSessionTurnCompletion } from '../../../shared/agent-session/view/agent-session-turn-completion-wire'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import type { OrcaRuntimeService } from '../orca-runtime'
import { currentRunCoordinatorOrcaSessionId } from './db/runs/run-coordinator-orca-session'
import { handOverCoordinatorChatRuns } from './db/runs/run-coordinator-handover'
import { observeChatAssignee } from './workers/lifecycle/chat-assignee'
import { conversationRecordReader } from './addressing/session-lineage/structured-session-lineage'
import { sendAgentTurn } from './turn-delivery/send-agent-turn'
import { sameJournalCursor } from '../../native-chat/agent-session-journal/replay/journal-cursor'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'

export type QuotaRuntime = Pick<
  OrcaRuntimeService,
  'getOrchestrationDb' | 'cancelMessageWaiters' | 'withdrawStaleChatMail'
>

export type Nomination = {
  runId: string
  generation: number
  owner: OrcaSessionId
  standby: OrcaSessionId
  ownerFence: number
  standbyFence: number
  armedAt: number
  after: AgentJournalCursor
  cancelled: boolean
  consumed?: boolean
}
export function eligible(
  host: StructuredAgentSessionHost,
  runtime: QuotaRuntime,
  id: OrcaSessionId,
  standby: boolean
): boolean {
  const record = host.deps.store.getRecord(id)
  if (
    !record ||
    record.location.executionHostId !== host.deps.store.hostId ||
    record.location.wslDistro !== null ||
    host.deps.toolFreeSession?.(id) ||
    (record.provider !== 'claude' && record.provider !== 'codex') ||
    !host.hasSession(id) ||
    !host.agentRunning(id)
  ) {
    return false
  }
  const db = runtime.getOrchestrationDb()
  const observed = observeChatAssignee(id, db, conversationRecordReader(host.deps.store))
  if (
    observed.status !== 'live' ||
    observed.session.sessionId !== id ||
    db.getActiveDispatchForIdentity(formatOrcaSessionAddress(id))
  ) {
    return false
  }
  const summary = host.readStatusSummary(id)
  if (
    summary?.hostExecutionPhase !== 'ready' ||
    summary.backgroundTasks?.length ||
    summary.children?.length
  ) {
    return false
  }
  return (
    !standby ||
    db.runsBoundToCoordinator({ orcaSessionId: id, paneKey: null, terminalHandle: null }).length ===
      0
  )
}

export async function transferQuotaCoordinator(
  runtime: QuotaRuntime,
  host: StructuredAgentSessionHost,
  nomination: Nomination,
  event: AgentSessionTurnCompletion
): Promise<boolean> {
  const { runId, owner, standby, generation } = nomination
  const db = runtime.getOrchestrationDb()
  const matches = () => {
    const run = db.getRun(runId)
    return (
      !nomination.cancelled &&
      run?.legacy === 0 &&
      run.consumer_generation === generation &&
      currentRunCoordinatorOrcaSessionId(run) === owner &&
      host.deps.store.getRecord(owner)?.lease.runtimeFence === nomination.ownerFence &&
      host.deps.store.getRecord(standby)?.lease.runtimeFence === nomination.standbyFence &&
      eligible(host, runtime, owner, false) &&
      eligible(host, runtime, standby, true)
    )
  }
  if (
    event.sessionId !== owner ||
    !event.journalCursor ||
    event.journalCursor.epoch !== nomination.after.epoch ||
    event.journalCursor.sequence <= nomination.after.sequence ||
    event.scope.executionHostId !== host.deps.store.hostId ||
    event.scope.wslDistro !== null ||
    (event.failure !== undefined && event.failure.kind !== 'usageLimitReached') ||
    event.outcome !== 'failure' ||
    event.completedAt < nomination.armedAt ||
    Date.now() - event.completedAt > 30_000 ||
    event.completedAt > Date.now() ||
    !matches()
  ) {
    return false
  }
  const journal = (await host.conversation(owner)).journal
  const cut = await journal.reads.usageLimitCut()
  if (
    !cut ||
    cut.fence !== nomination.ownerFence ||
    (cut.resetsAt !== undefined && cut.resetsAt <= Date.now())
  ) {
    return false
  }
  const source = await host.currentWork(owner)
  if (
    source?.queueState().latestTurn?.turn.turnId !== event.turnId ||
    source.queueState().latestTurn?.itemId !== cut.turnItemId ||
    source.working() ||
    source.owesAnySend() ||
    source.hasActionablePrompt()
  ) {
    return false
  }
  // Durable cancellation precedes transfer; an uncertain wake must never revive the old consumer.
  if (nomination.consumed || !matches()) {
    return false
  }
  nomination.consumed = true
  const targetJournal = (await host.conversation(standby)).journal
  if (await targetJournal.reads.usageLimitCut()) {
    return false
  }
  const histories = await Promise.all(
    [owner, standby].map((sessionId) => host.history({ sessionId, direction: 'tail' }))
  )
  if (
    histories.some(
      (history) =>
        !history.ok ||
        history.page.backgroundTasks?.incomplete ||
        history.page.backgroundTasks?.tasks?.length ||
        history.page.backgroundTasks?.children?.length
    )
  ) {
    return false
  }
  const target = await host.currentWork(standby)
  if (
    !target ||
    target.working() ||
    target.owesAnySend() ||
    target.hasActionablePrompt() ||
    !matches()
  ) {
    return false
  }
  await host.deps.store.cancelUsageLimitContinue(owner, {
    turnItemId: cut.turnItemId,
    resetsAt: cut.resetsAt ?? 0
  })
  const current = await host.currentWork(owner)
  if (
    !target ||
    !current ||
    target.working() ||
    target.owesAnySend() ||
    target.hasActionablePrompt() ||
    current.working() ||
    current.owesAnySend() ||
    current.hasActionablePrompt() ||
    current.queueState().latestTurn?.turn.turnId !== event.turnId ||
    !sameJournalCursor(target.cursor, targetJournal.cursor()) ||
    !sameJournalCursor(current.cursor, journal.cursor()) ||
    Date.now() - event.completedAt > 30_000 ||
    (cut.resetsAt !== undefined && cut.resetsAt <= Date.now()) ||
    !matches()
  ) {
    return false
  }
  if (!handOverCoordinatorChatRuns(db, owner, standby, { runId, generation })) {
    return false
  }
  runtime.cancelMessageWaiters(`run:${runId}`)
  runtime.withdrawStaleChatMail([`run:${runId}`])
  const operationId = `${String(Math.trunc(event.completedAt)).padStart(13, '0')}-${createHash('sha256').update(`${runId}:${generation}:${event.turnId}`).digest('hex').slice(0, 32)}`
  const outcome = await sendAgentTurn({
    kind: 'structured-session',
    host,
    sessionId: standby,
    callerKey: 'trusted-local:coordinator-quota-failover',
    turn: {
      operationId,
      expectedRuntimeFence: nomination.standbyFence,
      delivery: 'queue',
      beforeRun: () => {
        const run = db.getRun(runId)
        if (
          !run ||
          run.consumer_generation !== generation + 1 ||
          currentRunCoordinatorOrcaSessionId(run) !== standby
        ) {
          throw new Error('Coordinator binding changed before handoff delivery.')
        }
      },
      body: {
        kind: 'message',
        role: 'user',
        blocks: [
          {
            type: 'text',
            text: `You now coordinate existing Run ${runId}, consumer generation ${generation + 1}, after its previous coordinator reached a provider usage limit. Inspect orchestration run-show and orchestration check for this Run, including active workers and pending questions/results, before continuing. Preserve existing Task and Dispatch identities; do not replay the original prompt or launch replacement workers. Automatic failover is off; do not return ownership without explicit instruction.`
          }
        ]
      }
    }
  })
  if (outcome.kind === 'refused') {
    throw new Error(`Coordinator transferred; standby delivery refused: ${outcome.refusal.message}`)
  }
  if (outcome.kind === 'queued' || outcome.submission?.dispatchState !== 'accepted') {
    host.deps.logger.warn(
      'Coordinator transferred; inspect standby delivery before manual recovery',
      {
        scope: 'coordinator-quota-failover',
        runId,
        sessionId: standby,
        clientMessageId: outcome.clientMessageId
      }
    )
  }
  return true
}
