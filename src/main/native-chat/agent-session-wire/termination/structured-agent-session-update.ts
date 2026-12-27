import { randomUUID } from 'node:crypto'
import { agentSessionRunPlacement } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleRoot } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionLeaseAdmitsWriter } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import { structuredAgentSessionHandingOver } from '../delivery/structured-agent-session-handing-over'
import type { StructuredAgentSessionHostContextSource } from '../host/structured-agent-session-host-contexts'
import { sameProviderChild } from '../host/structured-agent-session-provider-child'
import { createStructuredAgentSessionRestartCandidateReader } from '../recovery/structured-agent-session-restart-candidates'
import { quitKeepsStructuredAgent } from './structured-agent-session-quit-keeps-agent'
import { unchangedStructuredAgentSessionChild } from './structured-agent-session-unchanged-child'
import { structuredAgentSessionWorkingAtStop } from './structured-agent-session-working-at-teardown'

type UpdateHost = Pick<
  StructuredAgentSessionHostContextSource,
  'sessions' | 'runtimeState' | 'lifetime' | 'tasks' | 'deps' | 'clientDelivery' | 'now'
>
type Check = () => boolean
type RestartCheck = { marker: AgentSessionResumeMarker; current: Check }

/** Keep every agent attached until quit, including when the desktop cancels after the recount. */
export async function assessUpdateChats(
  host: UpdateHost,
  stillFenced?: Check,
  allowRestartResume = false
): Promise<{
  blockedIds: string[]
  needsRelay: boolean
  recheckBeforeStop?: (resumeEnabled: boolean) => boolean
}> {
  const { sessions, runtimeState, lifetime, tasks, deps, clientDelivery } = host
  const safe = new Map<string, Check>()
  const restart = new Map<string, RestartCheck>()
  await Promise.allSettled(
    [...sessions].map(async ([id, session]) => {
      const { child } = session
      if (!child || child.phase !== 'ready' || child.close || quitKeepsStructuredAgent(id, child)) {
        return
      }
      const unchanged = unchangedStructuredAgentSessionChild(session, child)
      const queue = session.journal.queuedMessages
      const revision = queue.revision()
      const waiting = queue.waitingCount()
      if (
        waiting === undefined
          ? (await queue.list()).some((card) => card.state === 'waiting')
          : waiting > 0
      ) {
        return
      }
      const current = () =>
        sessions.get(id) === session &&
        queue.revision() === revision &&
        session.child === child &&
        child.phase === 'ready' &&
        !child.close &&
        !child.outcomeLost &&
        !session.switchCommand &&
        !session.restartResume &&
        !(session.lastEndedChild && sameProviderChild(session.lastEndedChild, child)) &&
        !runtimeState.acquireAborts.has(id) &&
        !structuredAgentSessionHandingOver(session.journal).size &&
        !child.heldSends?.()?.size &&
        !quitKeepsStructuredAgent(id, child)
      const idle = await lifetime.idleSweep.retireIdleChild(
        tasks,
        id,
        () =>
          current() &&
          unchanged() &&
          !runtimeState.hasPendingIngress(id) &&
          !deps.adapter.liveTurnId?.(id),
        (stillIdle) => safe.set(id, stillIdle)
      )
      if (idle || !allowRestartResume || !deps.recoveryCapsule || !current()) {
        return
      }
      const marker = await restartMarker(host, id)
      if (!marker) {
        return
      }
      const stillRunning = () => {
        const record = deps.store.getRecord(id)
        const placement = record && agentSessionRunPlacement(record)
        const head = record && agentSessionProviderHandleChainHead(record.providerHandleChain)
        const turn = deps.adapter.liveTurnId?.(id)
        return (
          current() &&
          !!record &&
          placement?.kind === 'direct' &&
          placement.fence === child.fence &&
          record.lease.runtimeFence === child.fence &&
          agentSessionLeaseAdmitsWriter(record.lease) &&
          !!head &&
          agentSessionProviderHandleRoot(head.handle) === marker.providerHandleRoot &&
          record.providerContextBoundary?.operationId === marker.contextClearOperationId &&
          !deps.store.isSessionExplicitlyClosed(id) &&
          !runtimeState.hasDeliveryWork(id) &&
          !clientDelivery.childWorkOpen(id) &&
          !deps.adapter.holdsDispatch?.(id) &&
          (turn === undefined || turn === marker.work.id)
        )
      }
      if (stillRunning()) {
        restart.set(id, { marker, current: stillRunning })
      }
    })
  )
  if (restart.size) {
    await checkRestartCandidates(host, restart, safe, stillFenced)
  }

  // A child may have started, changed generation or lost its relay during another chat's check.
  const blocked = new Set([
    ...tasks.pendingAttachSessionIds(),
    ...runtimeState.startFlights.startingSessionIds(),
    ...runtimeState.acquireAborts.activeSessionIds()
  ])
  let needsRelay = false
  let needsResume = false
  const checks: Check[] = []
  for (const [id, { child }] of sessions) {
    if (child && quitKeepsStructuredAgent(id, child)) {
      needsRelay = true
      continue
    }
    const check = safe.get(id)
    const resumable = !!child && restart.has(id)
    if (
      runtimeState.hasDeliveryWork(id) ||
      (!resumable && runtimeState.hasPendingIngress(id)) ||
      (child && ((stillFenced && !stillFenced()) || !check?.()))
    ) {
      blocked.add(id)
    } else if (child && check && stillFenced) {
      needsResume ||= resumable
      checks.push(check)
    }
  }
  return {
    blockedIds: [...blocked],
    needsRelay,
    ...(checks.length && !blocked.size
      ? {
          recheckBeforeStop: (resumeEnabled: boolean) =>
            (!needsResume || resumeEnabled) && checks.every((check) => check())
        }
      : {})
  }
}

async function restartMarker(
  { sessions, deps, clientDelivery, now }: UpdateHost,
  sessionId: string
): Promise<AgentSessionResumeMarker | null> {
  const session = sessions.get(sessionId)
  if (!session) {
    return null
  }
  const marker = await structuredAgentSessionWorkingAtStop({
    sessionId,
    session,
    getRecord: deps.store.getConversation,
    childWork: clientDelivery.readChildWork,
    childWorkOpen: clientDelivery.childWorkOpen,
    trigger: 'quit',
    teardownId: randomUUID(),
    now: now()
  })
  return marker?.work.kind === 'turn' &&
    marker.activity?.state === 'working' &&
    marker.activity.prompts.length === 0 &&
    marker.activity.tasks.length === 0 &&
    !(await session.journal.reads.input({ kind: 'recoverable-submissions' })).submissions.length
    ? marker
    : null
}

async function checkRestartCandidates(
  host: UpdateHost,
  restart: Map<string, RestartCheck>,
  safe: Map<string, Check>,
  stillFenced?: Check
): Promise<void> {
  const { sessions, deps, runtimeState, now } = host
  const markers = [...restart.values()].map(({ marker }) => marker)
  const probe = stillFenced ? { probeWriteWhile: stillFenced } : undefined
  if (!(await deps.recoveryCapsule?.canRecordForAutomaticContinuation(markers, now(), probe))) {
    return
  }
  const derive = createStructuredAgentSessionRestartCandidateReader({
    sessions,
    getRecord: deps.store.getRecord,
    adapter: deps.adapter,
    agents: deps.agents,
    movedOn: async (marker) => !restart.get(marker.sessionId)?.current(),
    savedByNewerOrca: () => deps.journalDatabase.readOnly,
    isSessionClosed: (id) => deps.store.isSessionExplicitlyClosed(id)
  })
  const { candidates } = await derive(markers, 'may-be-held')
  const refresh = async ({ sessionId }: { sessionId: string }) => {
    safe.delete(sessionId)
    const { marker, current } = restart.get(sessionId)!
    if (!current() || !(await runtimeState.lifecycleBarrier(sessionId)).ok || !current()) {
      return
    }
    const session = sessions.get(sessionId)
    if (!session?.child) {
      return
    }
    const revision = session.operationalRevision
    const outputOnly = session.journal.watchAssistantOutput()
    // Include writes admitted before the guard was installed in the final snapshot.
    await session.journal.readInOrder(() => undefined)
    const latest = await restartMarker(host, sessionId)
    if (
      latest?.work.id === marker.work.id &&
      latest.journalCursor?.epoch === marker.journalCursor?.epoch &&
      latest.latestUserItemId === marker.latestUserItemId &&
      latest.contextClearOperationId === marker.contextClearOperationId &&
      latest.providerHandleRoot === marker.providerHandleRoot
    ) {
      safe.set(sessionId, () => {
        // Hand a buffered provider batch to the journal before checking for new prompts.
        runtimeState.sealEventSink(sessionId)
        return outputOnly() && current() && session.operationalRevision === revision
      })
    }
  }
  await Promise.allSettled(candidates.map(refresh))
  // A change during a slower sibling's check gets one fresh snapshot.
  const advanced = candidates.filter(({ sessionId }) => {
    const proof = safe.get(sessionId)
    return proof && !proof()
  })
  if (advanced.length) {
    await Promise.allSettled(advanced.map(refresh))
  }
}
