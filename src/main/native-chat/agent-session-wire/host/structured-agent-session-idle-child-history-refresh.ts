// Safe idle-child retirement and post-retirement reconciliation when external transcript history
// provably advances while a warm idle provider child is still attached.

import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import type { AgentSessionConversationView as View } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import { sameJournalCursor } from '../../agent-session-journal/replay/journal-cursor'
import { keptRunningProviderRelayPid } from '../../../provider-relay/app-provider-relays'
import { structuredAgentSessionHandingOver } from '../delivery/structured-agent-session-handing-over'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { unchangedStructuredAgentSessionChild } from '../termination/structured-agent-session-unchanged-child'
import * as atRest from './structured-agent-session-at-rest-history-refresh'
import type { StructuredAgentSessionHostSession as HostSession } from './structured-agent-session-host-types'
import { structuredAgentSessionKeptAtOpen } from './structured-agent-session-kept-at-open'
import { sameProviderChild } from './structured-agent-session-provider-child'

const rewinding = (r: View) =>
  r.rewind?.phase === 'prepared' || r.rewind?.phase === 'provider-succeeded'
const handleKey = (r: View) => {
  const h = activeProviderContext(r).head?.handle
  return h ? `${h.nativeId}\0${h.resumeCursor ?? ''}` : ''
}
const homeKey = (h: View['accountHome'] | undefined) =>
  !h ? '' : 'path' in h ? `${h.variable}:${h.path}` : JSON.stringify(h)
const acctKey = (r: View, c: NonNullable<HostSession['child']>) =>
  `${homeKey(r.accountHome)}\0${homeKey(r.launchedAccount?.accountHome)}\0${r.launchedAccount?.accountId ?? ''}\0${homeKey(c.accountHome)}\0${c.accountKey ?? ''}`

async function hasQueuedSend(s: HostSession, signal?: AbortSignal) {
  if (structuredAgentSessionHandingOver(s.journal).size > 0) {
    return true
  }
  const [rec, pending] = await Promise.all([
    s.journal.reads.input({ kind: 'recoverable-submissions' }),
    s.journal.reads.pendingSubmissions()
  ])
  signal?.throwIfAborted()
  return pending.length > 0 || rec.submissions.some(isQueuedAgentJournalSubmission)
}

export async function refreshIdleChildStructuredAgentSessionAtRestHistory(
  ctx: atRest.RefreshOpenAtRestHistoryContext,
  id: string,
  session: HostSession,
  record: View
): Promise<void> {
  const adapter = ctx.deps.agents?.registration(record.provider)?.adapter
  const reconcile = adapter?.reconcileAtRestHistory
  const prove = adapter?.proveExternalHistoryAdvance
  const retire = ctx.retireIdleChild
  const child = session.child
  const commit = session.lastProviderTurnCommit
  if (
    !reconcile ||
    !prove ||
    !retire ||
    child?.phase !== 'ready' ||
    child.close ||
    commit?.fence !== child.fence ||
    commit.generation !== child.generation ||
    commit.physicalCursor.epoch !== session.journal.physicalCursor().epoch ||
    !Number.isFinite(commit.committedAt) ||
    commit.committedAt <= 0
  ) {
    return
  }
  const initCursor = session.journal.cursor()
  const initPhysical = session.journal.physicalCursor()
  const initNativeId = activeProviderContext(record).head?.handle.nativeId ?? null
  const initHandle = handleKey(record)
  const initAccount = acctKey(record, child)
  const unchanged = unchangedStructuredAgentSessionChild(session, child)
  const sessionOk = () =>
    !ctx.signal?.aborted &&
    ctx.sessions.get(id) === session &&
    !ctx.isStarting(id) &&
    keptRunningProviderRelayPid(id) === null
  const isIdle = (): boolean => {
    const rt = ctx.runtimeState
    const local =
      sessionOk() &&
      unchanged() &&
      child.phase === 'ready' &&
      !(session.lastEndedChild && sameProviderChild(session.lastEndedChild, child)) &&
      !session.switchCommand &&
      !session.restartResume &&
      session.lastProviderTurnCommit === commit &&
      !rt?.hasDeliveryWork?.(id) &&
      !rt?.acquireAborts?.has(id) &&
      !rt?.hasPendingIngress?.(id) &&
      !ctx.clientDelivery?.childWorkOpen?.(id) &&
      !ctx.deps.adapter?.holdsDispatch?.(id) &&
      (child.heldSends?.()?.size ?? 0) === 0 &&
      structuredAgentSessionHandingOver(session.journal).size === 0
    const latest = local ? ctx.deps.store.getConversation(id) : null
    return (
      latest !== null &&
      latest.currentFence === record.currentFence &&
      latest.provider === record.provider &&
      handleKey(latest) === initHandle &&
      acctKey(latest, child) === initAccount &&
      !rewinding(latest) &&
      !ctx.deps.hasOpenDispatch?.(latest) &&
      latest.ownerObservation.claimStatus !== 'conflicted' &&
      latest.ownerObservation.handoffStage === null &&
      latest.ownerObservation.handoffOperationId === null
    )
  }
  const retiredQuiet = () =>
    sessionOk() &&
    session.child === null &&
    session.lastEndedChild?.fence === child.fence &&
    session.lastEndedChild?.generation === child.generation &&
    sameJournalCursor(initCursor, session.journal.cursor()) &&
    sameJournalCursor(initPhysical, session.journal.physicalCursor())
  if (!isIdle()) {
    return
  }
  try {
    const workHost = { store: ctx.deps.store, sessions: ctx.sessions }
    const [work, queued] = await Promise.all([
      readHostStructuredAgentSessionWork(workHost, id, { kind: 'child-work' }, ctx.signal),
      hasQueuedSend(session, ctx.signal)
    ])
    const assertCurrent = () => {
      if (!isIdle()) {
        throw new Error('session-child-active')
      }
    }
    const advanced =
      isIdle() &&
      !work.activeTurn &&
      !work.actionablePrompt &&
      !queued &&
      (await prove({
        record,
        journal: session.journal,
        logger: ctx.deps.logger,
        committedAt: commit.committedAt,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
        assertCurrent
      }))
    if (
      !advanced ||
      !isIdle() ||
      !(await retire(id, isIdle, ctx.signal)) ||
      !retiredQuiet() ||
      (await hasQueuedSend(session, ctx.signal))
    ) {
      return
    }
    const fresh = ctx.deps.store.getConversation(id)
    if (
      !fresh ||
      fresh.provider !== record.provider ||
      fresh.currentFence < record.currentFence ||
      (activeProviderContext(fresh).head?.handle.nativeId ?? null) !== initNativeId ||
      rewinding(fresh) ||
      !atRest.isOwnerObservationAtRest(fresh.ownerObservation) ||
      fresh.ownerObservation.deathEvidence?.ownerFence !== record.currentFence ||
      (await structuredAgentSessionKeptAtOpen(fresh)) ||
      !retiredQuiet()
    ) {
      return
    }
    await atRest.reconcileAtRestSession(ctx, id, session, fresh, reconcile)
  } catch (error) {
    if (!ctx.signal?.aborted && !(error instanceof Error && error.message.startsWith('session-'))) {
      ctx.deps.logger.warn('reconciling external provider history on open failed', {
        scope: 'open-at-rest-history-reconcile',
        sessionId: record.sessionId,
        error
      })
    }
  }
}
