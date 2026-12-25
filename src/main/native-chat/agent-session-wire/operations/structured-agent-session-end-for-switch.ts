import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { providerChildExitProven } from '../host/structured-agent-session-provider-child'
import type { ReviewedSwitch } from '#shared/agent-status/child-work/agent-child-work-stop-targets'
import { switchCommandRoster } from '#shared/agent-status/child-work/agent-child-work-stop-targets'
import { agentChildWorkFencesEqual } from '#shared/agent-status/child-work/agent-status-child-work'
import { isAgentSessionProviderSwitchReleased } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  queuedByPersonInOrca,
  type QueuedMessageRow
} from '../../agent-session-journal/queued-messages/queued-message-table'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import { unchangedStructuredAgentSessionChild } from '../termination/structured-agent-session-unchanged-child'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import {
  mutateStructuredAgentSession,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import {
  cancelPlan,
  type StructuredAgentSessionCancelRequest
} from './structured-agent-session-mutation-plans'
import { openForProviderWrite } from './structured-agent-session-send-preparation'
import { providerSwitchWakeUpCheck } from './structured-agent-session-provider-switch-owed-work'
import type { ChatStopSurface } from './structured-agent-session-chat-stop'
import { acceptStopTarget } from './structured-agent-session-stop-acceptance'
import {
  refusalFor,
  resolveQueuedStructuredAgentSessionTarget
} from './structured-agent-session-queued-target-resolution'

type Context = StructuredAgentSessionMutationContext

function authorizedRequest(
  caller: StructuredAgentSessionCaller,
  surface: ChatStopSurface,
  params: StructuredAgentSessionCancelRequest,
  review: ReviewedSwitch
): boolean {
  return (
    surface.canEndForSwitch === true &&
    caller.userClient === 'desktop' &&
    caller.readsAgent?.(review.targetAgent) !== false &&
    params.turnId === 'queued-switch' &&
    params.scope === 'background-tasks' &&
    params.taskId === undefined &&
    params.prompt === undefined &&
    !!review.sourceGeneration &&
    review.runtimeFence === params.envelope.expectedRuntimeFence
  )
}

function reviewedTarget(row: QueuedMessageRow | null, review: ReviewedSwitch) {
  if (
    !row?.targetSelection ||
    row.targetSelection.agent !== review.targetAgent ||
    row.messageId !== review.messageId ||
    row.fingerprint !== review.bodyFingerprint ||
    row.state !== 'waiting' ||
    row.holdReason ||
    row.body.command ||
    !queuedByPersonInOrca(row)
  ) {
    return null
  }
  return row.targetSelection
}

function reviewedRoster(context: Context, id: string, review: ReviewedSwitch) {
  const ids = review.commands.map((command) => command.providerId)
  if (!ids.length || new Set(ids).size !== ids.length) {
    return null
  }
  const captured = context.captureChildWorkStops(id, ids)
  return () => {
    if (!captured.coversAll?.() || context.childWorkIncomplete(id)) {
      return false
    }
    const live = switchCommandRoster(context.readChildWork(id))
    if (!live || live.length !== ids.length) {
      return false
    }
    const byId = new Map(live.map((view) => [view.providerId, view]))
    return review.commands.every((command) => {
      const view = byId.get(command.providerId)
      return (
        !!view &&
        view.childWorkId === command.childWorkId &&
        agentChildWorkFencesEqual(view.invocation, command.invocation) &&
        captured.current(command.providerId, command)
      )
    })
  }
}

/** Retire only the reviewed idle source. Normal queue delivery still owns the switch and the send. */
export function endRuntimeForQueuedSwitch(
  context: Context,
  caller: StructuredAgentSessionCaller,
  params: StructuredAgentSessionCancelRequest,
  review: ReviewedSwitch,
  surface: ChatStopSurface
) {
  const { envelope } = params
  const id = envelope.sessionId
  const { store, adapter } = context.deps
  const declined = { ok: true as const, value: { cancelled: false } }
  return mutateStructuredAgentSession(
    context,
    caller,
    envelope,
    {
      ...cancelPlan(params),
      run: async (ctx) => {
        const session = context.sessions.get(id)
        const child = session?.child
        if (
          !session ||
          !child ||
          child.phase === 'starting' ||
          child.close ||
          !authorizedRequest(caller, surface, params, review) ||
          child.generation !== review.sourceGeneration ||
          ctx.fence !== review.runtimeFence ||
          child.fence !== ctx.fence
        ) {
          return declined
        }
        const rosterMatches = reviewedRoster(context, id, review)
        const queue = session.journal.queuedMessages
        const snapshot = unchangedStructuredAgentSessionChild(session, child)
        const target = reviewedTarget(await queue.nextInputCard(), review)
        const record = store.getRecord(id)
        if (!target || !record || target.agent === record.provider || !snapshot()) {
          return declined
        }
        const available = () => {
          const record = store.getRecord(id)
          const stops = adapter.backgroundTaskStops?.(id)
          return (
            context.sessions.get(id) === session &&
            (context.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()) &&
            record !== null &&
            record.provider === ctx.agent &&
            !refusalFor(context, record, target.agent) &&
            record.lease.runtimeFence === ctx.fence &&
            record.rewind?.phase !== 'prepared' &&
            record.rewind?.phase !== 'provider-succeeded' &&
            !store.isSessionUnreadable?.(id) &&
            !context.startFlights.get(id) &&
            !queue.editLeases.hasActiveLease() &&
            !child.outcomeLost &&
            !child.heldSends?.()?.size &&
            !adapter.holdsDispatch?.(id) &&
            stops?.switchGeneration === review.sourceGeneration &&
            stops.supportsTaskStop &&
            !stops.hasLiveSchedule &&
            !context.deps.readWorkerDockPresence?.(id)?.open &&
            !context.deps.hasOpenDispatch?.(record) &&
            rosterMatches?.() === true
          )
        }
        if (!available()) {
          return declined
        }
        // Bound the account lookup while this session's mutations are serialized.
        const home = await withTimeout(
          resolveQueuedStructuredAgentSessionTarget(context, id, target),
          5_000,
          null
        )
        if (!home || !snapshot() || !available() || (await context.readStopping(id))) {
          return declined
        }
        const accepted = await acceptStopTarget(ctx)
        if (!accepted.ok) {
          return accepted
        }
        // The receipt may advance the journal. Recheck the head and work under a fresh cursor.
        const unchanged = unchangedStructuredAgentSessionChild(session, child)
        const head = await queue.nextInputCard()
        const host = { store, sessions: context.sessions }
        const { state } = await readHostStructuredAgentSessionWork(host, id, { kind: 'state' })
        const work = await readHostStructuredAgentSessionWork(host, id, { kind: 'child-work' })
        const wake = await providerSwitchWakeUpCheck(
          context,
          id,
          session,
          work.newestTurnCompletedAt
        )
        if (
          !reviewedTarget(head, review) ||
          state.activeTurn !== null ||
          state.owedEnteredSubmissions.length ||
          state.commandAdmission.promptPending ||
          work.activeTurn ||
          work.actionablePrompt ||
          wake.owed ||
          !unchanged() ||
          !available()
        ) {
          return declined
        }
        await context.stopAgent(id, {
          cause: 'evict',
          evictedBy: 'agent-switch',
          resting: true,
          onlyIf: () => unchanged() && available() && !wake.recheck()
        })
        if (
          context.sessions.get(id) !== session ||
          session.child !== null ||
          !providerChildExitProven(session, child)
        ) {
          return declined
        }
        // A forced exit may skip the provider's final roster frame. Only retire the proven owner.
        if (context.childWorkOpen(id)) {
          context.publishChildWork(id, [{ type: 'session-ended', observedAt: context.now() }])
        }
        context.wakeQueuedDrain?.(id)
        return { ok: true, value: { cancelled: true } }
      }
    },
    openForProviderWrite(context, envelope)
  )
}
