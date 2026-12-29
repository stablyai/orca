import { agentSessionRunPlacement } from '#shared/agent-session/lifecycle/agent-session-run-placement'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionResumeWork } from '#shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import { latestStructuredAgentSessionUserItem } from '#shared/agent-session/requests/structured-agent-session-latest-request'
import type { StructuredAgentSessionHost } from './structured-agent-session-host'
import type { StructuredAgentSessionHostContextSource } from './structured-agent-session-host-contexts'
import type { AgentSessionCloseEvidence } from '../providers/structured-agent-session-adapter-stop'
import { sameProviderChild } from './structured-agent-session-provider-child'
import {
  workspaceSleepChatAtRest,
  workspaceSleepStartAborts
} from '../termination/structured-agent-session-workspace-sleep-stop'
import { structuredAgentSessionWorkingAtStop } from '../termination/structured-agent-session-working-at-teardown'
import { holdClosedStructuredAgentSessionSends } from '../delivery/structured-agent-session-queued-pause'
import {
  restartContinuationId,
  type MoveDestination
} from '../recovery/structured-agent-session-restart-continuation-envelope'
import { structuredAgentSessionHostRestartResumeSurfaces } from '../recovery/structured-agent-session-restart-resume-wiring'
import {
  continuationDeps,
  RestartContinuationSupersededError,
  startStructuredAgentSessionContinuation
} from '../recovery/structured-agent-session-restart-continuation'

type Context = Omit<StructuredAgentSessionHostContextSource, 'eventRecovery'>

export type ChatMoveCut = {
  work: AgentSessionResumeWork
  latestUserItemId: string | null
  clientMessageId: string
}

type MoveStop =
  | { agent: 'unproven' }
  | { agent: 'gone'; commands: 'ended' | 'unproven'; cut: ChatMoveCut | null }

export async function stopForMove(h: Context, id: string, moveId: string): Promise<MoveStop> {
  const { deps, sessions, runtimeState, lifetime, clientDelivery } = h
  const unproven = { agent: 'unproven' } as const
  const starts = workspaceSleepStartAborts(() => runtimeState, id)
  if (!deps.store.getRecord(id) || lifetime.signal.aborted) {
    return unproven
  }
  starts.cut(sessions.get(id)?.journal)
  try {
    const result = await h
      .serialize(id, async (): Promise<MoveStop> => {
        const record = deps.store.requireWritableRecord(id)
        starts.abort()
        const session = sessions.get(id)
        const child = session?.child
        if (!session || !child) {
          const placement = agentSessionRunPlacement(record)
          if (
            (placement?.kind === 'relayed' && (!placement.rootExited || placement.outcomeLost)) ||
            record.lease.deathEvidence?.kind === 'kill-delivered' ||
            session?.lastEndedChild?.outcomeLost
          ) {
            return unproven
          }
          return { agent: 'gone', commands: 'ended', cut: null }
        }
        await runtimeState.flushEventSink(id)
        const marker = await structuredAgentSessionWorkingAtStop({
          sessionId: id,
          session,
          getRecord: deps.store.getConversation,
          childWork: clientDelivery.readChildWork,
          childWorkOpen: clientDelivery.childWorkOpen,
          trigger: 'quit',
          teardownId: moveId,
          now: h.now()
        })
        if (
          !(await holdClosedStructuredAgentSessionSends(
            deps,
            id,
            session.journal,
            { mark: 'always' },
            'hostRestarted'
          ))
        ) {
          return unproven
        }
        const evidence: AgentSessionCloseEvidence = {}
        await lifetime.stopAgent(id, {
          cause: 'evict',
          quit: 'move',
          observeClose: (result) => Object.assign(evidence, result)
        })
        const ended = session.lastEndedChild
        if (
          !ended?.rootGone ||
          !sameProviderChild(ended, child) ||
          ended.deathEvidenceKind ||
          ended.outcomeLost ||
          evidence.outcomeLost ||
          evidence.deathEvidenceKind ||
          (evidence.root && evidence.root !== 'exited')
        ) {
          return unproven
        }
        const turn = marker?.work.kind === 'turn' ? await session.journal.reads.newestTurn() : null
        const finished =
          turn &&
          turn.turnId === marker?.work.id &&
          turn.outcome === 'success' &&
          marker.activity?.state !== 'done' &&
          !marker.activity?.tasks.length
        const cut =
          !marker || finished
            ? null
            : {
                work: marker.work,
                latestUserItemId: marker.latestUserItemId ?? null,
                clientMessageId: restartContinuationId(marker, moveId, marker.recordedAt)
              }
        return {
          agent: 'gone',
          commands: evidence.workload === 'exited' ? 'ended' : 'unproven',
          cut
        }
      })
      .finally(() => starts.settle({ deps, sessions, sessionId: id }, null))
    return await h.serialize(id, async () =>
      !lifetime.signal.aborted &&
      !runtimeState.startFlights.has(id) &&
      workspaceSleepChatAtRest(deps, sessions, id)
        ? result
        : unproven
    )
  } catch {
    return unproven
  }
}

export async function continueAfterMove(
  host: StructuredAgentSessionHost,
  h: Context,
  id: string,
  cut: ChatMoveCut,
  destination: MoveDestination
) {
  const { deps, sessions, lifetime } = h
  const { clientMessageId, work } = cut
  const superseded = { sessionId: id, outcome: 'superseded' } as const
  try {
    const { journal } = await host.conversation(id)
    const stillCut = async () => {
      if (
        lifetime.signal.aborted ||
        sessions.get(id)?.journal !== journal ||
        sessions.get(id)?.child ||
        (await journal.reads.submission(clientMessageId))
      ) {
        return false
      }
      const snapshot = await journal.reads.generation({ teardownAnchors: true })
      if (
        (latestStructuredAgentSessionUserItem(snapshot.items)?.itemId ?? null) !==
        cut.latestUserItemId
      ) {
        return false
      }
      if (work.kind === 'submission') {
        // The imported chat has the user row but no dispatch ledger from the old host.
        return snapshot.items.some((item) => item.itemId === agentJournalSubmissionKey(work.id))
      }
      const turn = await journal.reads.newestTurn()
      return turn?.turnId === work.id && !(await journal.stopMarks.personStopDecides(work.id))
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
    )
    return 'done' in started
      ? started.done
      : ((await started.verdict(lifetime.signal)) ?? (await started.settleUnanswered()))
  } catch (error) {
    if (error instanceof RestartContinuationSupersededError) {
      return superseded
    }
    return { sessionId: id, outcome: 'unknown' } as const
  }
}
