// Safe idle-child retirement and post-retirement reconciliation on proven external advance.

import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import type { AgentSessionConversationView as View } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { isQueuedAgentJournalSubmission } from '../../../../shared/agent-session/requests/agent-session-queued-submission'
import { sameJournalCursor } from '../../agent-session-journal/replay/journal-cursor'
import { keptRunningProviderRelayPid } from '../../../provider-relay/app-provider-relays'
import { structuredAgentSessionHandingOver } from '../delivery/structured-agent-session-handing-over'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import { unchangedStructuredAgentSessionChild } from '../termination/structured-agent-session-unchanged-child'
import type * as History from './structured-agent-session-at-rest-history-refresh'
import type { StructuredAgentSessionHostSession as HostSession } from './structured-agent-session-host-types'
import { structuredAgentSessionKeptAtOpen } from './structured-agent-session-kept-at-open'
import { sameProviderChild } from './structured-agent-session-provider-child'

const rewinding = (r: View) =>
  r.rewind?.phase === 'prepared' || r.rewind?.phase === 'provider-succeeded'
const homeKey = (h: View['accountHome'] | undefined) =>
  !h ? '' : 'path' in h ? `${h.variable}:${h.path}` : JSON.stringify(h)
const stateKey = (r: View, c: NonNullable<HostSession['child']>) => {
  const h = activeProviderContext(r).head?.handle
  return `${h ? `${h.nativeId}\0${h.resumeCursor ?? ''}` : ''}\0${homeKey(r.accountHome)}\0${homeKey(r.launchedAccount?.accountHome)}\0${r.launchedAccount?.accountId ?? ''}\0${homeKey(c.accountHome)}\0${c.accountKey ?? ''}`
}

async function hasQueuedSend(s: HostSession, signal?: AbortSignal) {
  const [rec, pending] = await Promise.all([
    s.journal.reads.input({ kind: 'recoverable-submissions' }),
    s.journal.reads.pendingSubmissions()
  ])
  signal?.throwIfAborted()
  return (
    structuredAgentSessionHandingOver(s.journal).size > 0 ||
    pending.length > 0 ||
    rec.submissions.some(isQueuedAgentJournalSubmission)
  )
}

export async function refreshIdleChildStructuredAgentSessionAtRestHistory(
  ctx: History.RefreshOpenAtRestHistoryContext,
  id: string,
  session: HostSession,
  record: View,
  atRest: Pick<
    typeof History,
    'isOwnerObservationAtRest' | 'reconcileAtRestSession' | 'withAtRestProofSignal'
  >
): Promise<void> {
  const { deps, sessions, runtimeState: rt, clientDelivery, retireIdleChild: retire, signal } = ctx
  const adapter = deps.agents?.registration(record.provider)?.adapter
  const reconcile = adapter?.reconcileAtRestHistory
  const prove = adapter?.proveExternalHistoryAdvance
  const child = session.child
  const commit = session.lastProviderTurnCommit
  const okCommit =
    commit?.fence === child?.fence &&
    commit?.generation === child?.generation &&
    commit?.physicalCursor.epoch === session.journal.physicalCursor().epoch &&
    Number.isFinite(commit.committedAt) &&
    commit.committedAt > 0
  if (
    !reconcile ||
    !prove ||
    !retire ||
    child?.phase !== 'ready' ||
    child.close ||
    record.currentFence !== child.fence ||
    !okCommit
  ) {
    return
  }
  const initCursor = session.journal.cursor()
  const initPhysical = session.journal.physicalCursor()
  const initNativeId = activeProviderContext(record).head?.handle.nativeId ?? null
  const initState = stateKey(record, child)
  const unchanged = unchangedStructuredAgentSessionChild(session, child)
  const quiet = () =>
    !signal?.aborted &&
    sessions.get(id) === session &&
    !ctx.isStarting(id) &&
    keptRunningProviderRelayPid(id) === null &&
    !rt?.hasDeliveryWork?.(id) &&
    !rt?.hasPendingIngress?.(id) &&
    structuredAgentSessionHandingOver(session.journal).size === 0
  const isIdle = (): boolean => {
    const local =
      quiet() &&
      unchanged() &&
      child.phase === 'ready' &&
      !(session.lastEndedChild && sameProviderChild(session.lastEndedChild, child)) &&
      !session.switchCommand &&
      !session.restartResume &&
      session.lastProviderTurnCommit === commit &&
      !rt?.acquireAborts?.has(id) &&
      !clientDelivery?.childWorkOpen?.(id) &&
      !deps.adapter?.holdsDispatch?.(id) &&
      (child.heldSends?.()?.size ?? 0) === 0
    const latest = local ? deps.store.getConversation(id) : null
    const obs = latest?.ownerObservation
    return (
      latest?.currentFence === record.currentFence &&
      latest.provider === record.provider &&
      stateKey(latest, child) === initState &&
      !rewinding(latest) &&
      !deps.hasOpenDispatch?.(latest) &&
      obs?.claimStatus === 'live' &&
      !obs.unreconciled &&
      obs.handoffStage === null &&
      obs.handoffOperationId === null
    )
  }
  const retiredQuiet = () =>
    quiet() &&
    session.child === null &&
    session.lastEndedChild?.fence === child.fence &&
    session.lastEndedChild?.generation === child.generation &&
    sameJournalCursor(initCursor, session.journal.cursor()) &&
    sameJournalCursor(initPhysical, session.journal.physicalCursor())
  if (!isIdle()) {
    return
  }
  try {
    const [work, queued] = await Promise.all([
      readHostStructuredAgentSessionWork(
        { store: deps.store, sessions },
        id,
        { kind: 'child-work' },
        signal
      ),
      hasQueuedSend(session, signal)
    ])
    let revalidate: (() => Promise<boolean>) | undefined
    const advanced = async () =>
      isIdle() &&
      !work.activeTurn &&
      !work.actionablePrompt &&
      !queued &&
      (await prove({
        record,
        journal: session.journal,
        logger: deps.logger,
        committedAt: commit.committedAt,
        onRevalidate: (verify) => {
          revalidate = () => atRest.withAtRestProofSignal(signal, 10_000, verify)
        },
        ...(signal ? { signal } : {}),
        assertCurrent: () => {
          if (!isIdle()) {
            throw new Error('session-child-active')
          }
        }
      }))
    if (
      !(await advanced()) ||
      !isIdle() ||
      !(await retire(id, isIdle, revalidate ?? advanced, signal)) ||
      !retiredQuiet() ||
      (await hasQueuedSend(session, signal))
    ) {
      return
    }
    const fresh = deps.store.getConversation(id)
    const okFresh =
      fresh?.provider === record.provider &&
      fresh.currentFence > record.currentFence &&
      fresh.providerSwitchedAtFence === record.providerSwitchedAtFence &&
      (activeProviderContext(fresh).head?.handle.nativeId ?? null) === initNativeId &&
      !rewinding(fresh) &&
      atRest.isOwnerObservationAtRest(fresh.ownerObservation) &&
      fresh.ownerObservation.deathEvidence?.ownerFence === record.currentFence
    if (!okFresh || (await structuredAgentSessionKeptAtOpen(fresh)) || !retiredQuiet()) {
      return
    }
    await atRest.reconcileAtRestSession(ctx, id, session, fresh, reconcile)
  } catch (error) {
    if (!signal?.aborted && !(error instanceof Error && error.message.startsWith('session-'))) {
      deps.logger.warn('reconciling external provider history on open failed', {
        scope: 'open-at-rest-history-reconcile',
        sessionId: record.sessionId,
        error
      })
    }
  }
}
