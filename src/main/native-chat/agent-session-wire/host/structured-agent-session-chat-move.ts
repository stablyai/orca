import {
  agentSessionRunLaunchFence,
  agentSessionRunPlacement,
  relayedPlacementRootExited
} from '#shared/agent-session/lifecycle/agent-session-run-placement'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  ChatMoveCut,
  AgentSessionResumeMarker,
  AgentSessionResumeWork
} from '#shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { latestStructuredAgentSessionUserItem } from '#shared/agent-session/requests/structured-agent-session-latest-request'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { StructuredAgentSessionHost } from './structured-agent-session-host'
import type { StructuredAgentSessionHostContextSource } from './structured-agent-session-host-contexts'
import type { StructuredAgentSessionProviderChildIdentity } from './structured-agent-session-host-types'
import {
  sameProviderChild,
  structuredAgentSessionConversationFence
} from './structured-agent-session-provider-child'
import { providerRelayRunLiveness } from '../../../provider-relay/app-provider-relays'
import { moving } from './structured-agent-session-account-move-transition'
import {
  stopWorkspaceSleepChat,
  workspaceSleepStartAborts
} from '../termination/structured-agent-session-workspace-sleep-stop'
import { stopAgentSessionProviderRoot } from '../termination/structured-agent-session-provider-exit-proof'
import { structuredAgentSessionWorkingAtStop } from '../termination/structured-agent-session-working-at-teardown'
import { sentSinceStop } from '../delivery/structured-agent-session-queued-stop'
import {
  holdClosedStructuredAgentSessionSends,
  liftStructuredQueueRestartHold
} from '../delivery/structured-agent-session-queued-pause'
import {
  restartContinuationId,
  secondContinuationId,
  type MoveDestination
} from '../recovery/structured-agent-session-restart-continuation-envelope'
import { verdictOf } from '../recovery/structured-agent-session-continuation-verdict'
import { structuredAgentSessionHostRestartResumeSurfaces } from '../recovery/structured-agent-session-restart-resume-wiring'
import {
  continuationDeps,
  RestartContinuationSupersededError,
  startStructuredAgentSessionContinuation
} from '../recovery/structured-agent-session-restart-continuation'

type Context = Omit<StructuredAgentSessionHostContextSource, 'eventRecovery'>

type MoveStop =
  | { agent: 'unproven' }
  | {
      agent: 'gone'
      commands: 'ended' | 'unproven'
      /** Null without `stopped` can also mean Orca no longer knows: a cut answered earlier stands. */
      cut: ChatMoveCut | null
      /** The person pressed Stop, so nothing may go on by itself. */
      stopped?: true
    }

/** What the stop of one agent found. The agent is gone when a second press asks, so it reads this. */
type Found = {
  child: StructuredAgentSessionProviderChildIdentity
  marker: AgentSessionResumeMarker | null
  commandsEnded: boolean
  personStop: AbortSignal
}
const findings = new WeakMap<AgentSessionJournal, Found>()

function findingsOf(
  journal: AgentSessionJournal,
  child: StructuredAgentSessionProviderChildIdentity | null | undefined
): Found | undefined {
  const found = findings.get(journal)
  return found && child && sameProviderChild(found.child, child) ? found : undefined
}

type ChatMove = NonNullable<ReturnType<(typeof moving)['get']>>

/** From the stop until the chat goes on, a person's Stop reaches the move as it does an account
 *  change. Any message, the continuation too, ends that: from there Stop is the ordinary one. */
function beginMove(h: Context, id: string, moveId: string, journal: AgentSessionJournal): ChatMove {
  const held = moving.get(journal)
  if (held?.chatMove === moveId) {
    return held
  }
  const cancel = new AbortController()
  const move: ChatMove = {
    cancel,
    chatMove: moveId,
    closed: {},
    send: (queued) => queued || endMove(journal, move)
  }
  moving.set(journal, move)
  // Saved, so the work stays stopped when the app restarts before the move is over.
  const save = async () => {
    const turn = await journal.reads.newestTurn()
    await journal.appendStopEvent(
      { reason: 'user-stop', ...(turn ? { turnId: turn.turnId } : {}) },
      structuredAgentSessionConversationFence(h.deps.store, id)
    )
  }
  cancel.signal.addEventListener('abort', () => {
    void save().catch((error: unknown) =>
      h.deps.logger.warn('saving a Stop during a move failed', {
        scope: 'chat-move',
        sessionId: id,
        error
      })
    )
  })
  return move
}

function endMove(journal: AgentSessionJournal, move: ChatMove | undefined): void {
  if (move?.chatMove && moving.get(journal) === move) {
    moving.delete(journal)
  }
}

/** Messages the agent never got wait again, until the chat goes on. */
const keepWaiting = (h: Context, id: string, journal: AgentSessionJournal): Promise<boolean> =>
  holdClosedStructuredAgentSessionSends(h.deps, id, journal, { mark: 'always' })

async function stopRunningAgent(
  h: Context,
  id: string,
  moveId: string,
  move: ChatMove
): Promise<boolean> {
  const { deps, sessions, runtimeState, lifetime, clientDelivery } = h
  const session = sessions.get(id)
  if (!session) {
    return true
  }
  const { child, journal } = session
  if (!child) {
    return keepWaiting(h, id, journal)
  }
  await runtimeState.flushEventSink(id)
  const launchFence = agentSessionRunLaunchFence(deps.store.getRecord(id), child.fence)
  const found: Found = findingsOf(journal, child) ?? {
    child: { fence: child.fence, generation: child.generation },
    marker: await structuredAgentSessionWorkingAtStop({
      sessionId: id,
      // A reply from before a restart carries the fence its agent was launched at.
      session: { journal, child: { ...child, fence: launchFence } },
      getRecord: deps.store.getConversation,
      childWork: clientDelivery.readChildWork,
      childWorkOpen: clientDelivery.childWorkOpen,
      trigger: 'quit',
      teardownId: moveId,
      now: h.now()
    }),
    commandsEnded: false,
    personStop: move.cancel.signal
  }
  findings.set(journal, found)
  if (!(await keepWaiting(h, id, journal))) {
    return false
  }
  await lifetime.stopAgent(id, { cause: 'evict', quit: 'move' })
  const evidence = move.closed ?? {}
  const ended = session.lastEndedChild
  found.commandsEnded = evidence.workload === 'exited'
  return (
    ended?.rootGone === true &&
    sameProviderChild(ended, child) &&
    !ended.deathEvidenceKind &&
    !evidence.outcomeLost &&
    !evidence.deathEvidenceKind &&
    (!evidence.root || evidence.root === 'exited')
  )
}

async function agentGone(h: Context, id: string): Promise<boolean> {
  const { deps, sessions, runtimeState, lifetime } = h
  const record = deps.store.getRecord(id)
  if (
    !record ||
    lifetime.signal.aborted ||
    runtimeState.startFlights.has(id) ||
    sessions.get(id)?.child
  ) {
    return false
  }
  const { adapter } = deps
  const owned = adapter.hasOwnedAcquisition?.(id) === true
  // A cancelled start can leave a process the record never learns the exit of; its release does.
  const released =
    owned &&
    (await stopAgentSessionProviderRoot(
      () => adapter.releaseAcquisition?.({ sessionId: id }) ?? Promise.resolve(false)
    ))
  const stopped = await stopWorkspaceSleepChat({
    deps,
    sessions,
    stopAgent: lifetime.stopAgent,
    sessionId: id,
    fence: record.lease.runtimeFence,
    child: null,
    owned,
    now: h.now
  })
  const after = deps.store.getRecord(id)
  const run = after && agentSessionRunPlacement(after)
  const death = after?.lease.deathEvidence
  // A shared server runs on, so its record never says its own process exited.
  const exited =
    released === true ||
    run?.kind !== 'relayed' ||
    (after !== null && relayedPlacementRootExited(after, run)) ||
    (death?.kind === 'exit-observed' && death.ownerFence === run.fence)
  return (
    stopped &&
    exited &&
    released !== 'kill-delivered' &&
    !(run?.kind === 'relayed' && run.outcomeLost) &&
    death?.kind !== 'kill-delivered' &&
    !sessions.get(id)?.lastEndedChild?.outcomeLost
  )
}

/** An agent that was never given a message ran no command. */
async function neverWorked(journal: AgentSessionJournal): Promise<boolean> {
  return (
    !(await journal.reads.newestTurn()) &&
    !(await journal.reads.generation()).submissions.some((send) => !neverReachedAgent(send))
  )
}

function neverReachedAgent(send: AgentJournalSubmission): boolean {
  return (
    send.dispatchState === 'rejected' &&
    send.handoverRecorded === true &&
    send.handedOverAt === undefined
  )
}

/** A person's Stop newer than every message, for a chat whose stop is no longer in memory. */
async function stoppedLast(journal: AgentSessionJournal): Promise<boolean> {
  const stop = await journal.stopMarks.latest()
  return stop?.event.reason === 'user-stop' && !(await sentSinceStop(journal, stop))
}

async function cutOf(
  journal: AgentSessionJournal,
  { marker, personStop }: Found,
  moveId: string
): Promise<ChatMoveCut | null> {
  if (!marker || personStop.aborted) {
    return null
  }
  const { work, activity } = marker
  // Handed back unrun: it waits as a message again, or its row says why it was refused.
  if (
    work.kind === 'submission' &&
    (await journal.reads.submission(work.id))?.dispatchState === 'rejected'
  ) {
    return null
  }
  const turn = await journal.reads.newestTurn()
  const ofWork =
    work.kind === 'turn'
      ? turn?.turnId === work.id
      : turn?.userItemId === agentJournalSubmissionKey(work.id)
  if (
    ofWork &&
    turn?.state === 'completed' &&
    (turn.outcome ?? 'success') === 'success' &&
    activity?.state !== 'done' &&
    !activity?.tasks.length
  ) {
    return null
  }
  return {
    work,
    latestUserItemId: marker.latestUserItemId ?? null,
    clientMessageId: restartContinuationId(marker, moveId, marker.recordedAt)
  }
}

/** Stops the chat's agent as Orca does when it closes. Asked again for the same move it answers the
 *  same, or that the person pressed Stop since. The caller always ends with continueAfterMove. */
export async function stopForMove(
  h: Context,
  id: string,
  moveId: string,
  reattach: (id: string) => Promise<unknown>
): Promise<MoveStop> {
  const { deps, sessions, runtimeState, lifetime } = h
  const unproven = { agent: 'unproven' } as const
  if (!deps.store.getRecord(id) || lifetime.signal.aborted) {
    return unproven
  }
  let opened: AgentSessionJournal
  try {
    // A chat at rest leaves memory; only its saved rows still tell what happened.
    opened = sessions.get(id)?.journal ?? (await lifetime.conversation(id)).journal
    // An agent that outlived the last run of Orca is attached first, or its cut reply is lost.
    const record = deps.store.getRecord(id)
    if (record && !sessions.get(id)?.child && (await providerRelayRunLiveness(record)) !== 'gone') {
      await reattach(id)
    }
  } catch (error) {
    deps.logger.warn('opening a chat for a move failed', {
      scope: 'chat-move',
      sessionId: id,
      error
    })
    return unproven
  }
  const move = beginMove(h, id, moveId, opened)
  const earlier = findings.get(opened)
  if (earlier && !earlier.personStop.aborted) {
    earlier.personStop = move.cancel.signal
  }
  const starts = workspaceSleepStartAborts(() => runtimeState, id)
  let result: MoveStop = unproven
  try {
    starts.cut(opened)
    const stopped = await h
      .serialize(id, () => {
        deps.store.requireWritableRecord(id)
        starts.abort()
        return stopRunningAgent(h, id, moveId, move)
      })
      .finally(() => starts.settle({ deps, sessions, sessionId: id }, null))
    if (stopped) {
      result = await h.serialize(id, async (): Promise<MoveStop> => {
        const session = sessions.get(id)
        // A start cut above can hand its message back only now.
        if (
          !(await agentGone(h, id)) ||
          (session && !(await keepWaiting(h, id, session.journal)))
        ) {
          return unproven
        }
        if (!session) {
          return { agent: 'gone', commands: 'unproven', cut: null }
        }
        const { journal } = session
        const found = findingsOf(journal, session.lastEndedChild)
        const stopped = found ? found.personStop.aborted : await stoppedLast(journal)
        return {
          agent: 'gone',
          commands: (found ? found.commandsEnded : await neverWorked(journal))
            ? 'ended'
            : 'unproven',
          cut: found ? await cutOf(journal, found, moveId) : null,
          ...(stopped ? { stopped } : {})
        }
      })
    }
  } catch (error) {
    deps.logger.warn('stopping a chat for a move failed', {
      scope: 'chat-move',
      sessionId: id,
      error
    })
  }
  // Nothing goes on by itself now, so the person's queue and Stop are the ordinary ones again.
  if (move.cancel.signal.aborted || result.agent === 'unproven' || result.commands === 'unproven') {
    endMove(opened, move)
  }
  return result
}

/** A person's Stop after this message, wherever the app restarted since. */
async function stoppedSince(journal: AgentSessionJournal, work: AgentSessionResumeWork) {
  if (work.kind === 'turn') {
    return journal.stopMarks.personStopDecides(work.id)
  }
  const stop = await journal.stopMarks.latest()
  const sent = (await journal.reads.submission(work.id))?.submittedSequence
  return stop?.event.reason === 'user-stop' && sent !== undefined && stop.sequence > sent
}

/** Lets the chat go on once: here when the move failed, there when it arrived. With no cut it only
 *  releases the messages the stop kept waiting. A person's own pause stays. */
export async function continueAfterMove(
  host: StructuredAgentSessionHost,
  h: Context,
  id: string,
  cut: ChatMoveCut | null,
  destination: MoveDestination
) {
  const { deps, sessions, lifetime } = h
  const begun = sessions.get(id)?.journal
  // Another move may begin while the agent starts: only this one ends here.
  const move = begun && moving.get(begun)
  let journal: AgentSessionJournal | undefined
  const answer = async () => {
    const opened = (await host.conversation(id)).journal
    journal = opened
    const { reads } = opened
    const found = findings.get(opened)
    const release = () =>
      h.serialize(id, () =>
        liftStructuredQueueRestartHold(
          opened,
          structuredAgentSessionConversationFence(deps.store, id)
        )
      )
    if (!cut) {
      await release()
      return { sessionId: id, outcome: 'released' } as const
    }
    const { work } = cut
    let clientMessageId = cut.clientMessageId
    let sent = await reads.submission(clientMessageId)
    let refused: string | undefined
    // Any other refusal is an answer: the person's Stop, or a start that failed.
    if (sent && neverReachedAgent(sent) && sent.rejection?.kind === 'hostRestarted') {
      refused = agentJournalSubmissionKey(clientMessageId)
      clientMessageId = secondContinuationId(clientMessageId)
      sent = await reads.submission(clientMessageId)
    }
    if (sent) {
      // Accepted, its first answer released them; a pause since then is the person's to lift.
      if (sent.dispatchState !== 'pending' && sent.dispatchState !== 'accepted') {
        await release()
      }
      return verdictOf(id, sent)
    }
    const stillCut = async () => {
      if (
        lifetime.signal.aborted ||
        found?.personStop.aborted ||
        sessions.get(id)?.journal !== opened ||
        sessions.get(id)?.child ||
        (await reads.submission(clientMessageId)) ||
        (await stoppedSince(opened, work))
      ) {
        return false
      }
      const { items } = await reads.generation({ teardownAnchors: true })
      const latest = latestStructuredAgentSessionUserItem(
        refused ? items.filter((item) => item.itemId !== refused) : items
      )
      if ((latest?.itemId ?? null) !== cut.latestUserItemId) {
        return false
      }
      // The imported chat has the user row but no dispatch ledger from the old host.
      return work.kind === 'submission'
        ? items.some((item) => item.itemId === agentJournalSubmissionKey(work.id))
        : (await reads.newestTurn())?.turnId === work.id
    }
    const options = continuationDeps(
      {
        ...structuredAgentSessionHostRestartResumeSurfaces(
          host,
          h.clientDelivery,
          h.now,
          lifetime.signal
        ),
        logger: deps.logger,
        sessions,
        conversationFence: () => deps.store.getConversation(id)?.currentFence ?? null
      },
      stillCut
    )
    const started = await startStructuredAgentSessionContinuation(
      options,
      id,
      { chatMove: destination },
      clientMessageId
    ).catch(async (error: unknown) => {
      // A newer message took over: it must not stay behind the stop's pause.
      if (error instanceof RestartContinuationSupersededError) {
        await release()
      }
      throw error
    })
    return 'done' in started
      ? started.done
      : ((await started.verdict(lifetime.signal)) ?? (await started.settleUnanswered()))
  }
  try {
    return await answer()
  } catch (error) {
    return error instanceof RestartContinuationSupersededError
      ? ({ sessionId: id, outcome: 'superseded' } as const)
      : ({ sessionId: id, outcome: 'unknown' } as const)
  } finally {
    if (journal) {
      endMove(journal, move)
      host.queued.refresh(id)
    }
  }
}
