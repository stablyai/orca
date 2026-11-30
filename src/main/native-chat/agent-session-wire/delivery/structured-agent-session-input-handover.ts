import {
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionInputAdmission
} from './structured-agent-session-input-admission'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { continuingStructuredAgentSessionInput } from './structured-agent-session-handing-over'
import type { StructuredAgentSessionDeliveryLoopDeps } from './structured-agent-session-delivery-loop-deps'
import { awaitToolsRefresh } from './structured-agent-session-delivery-loop-deps'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild
} from '../host/structured-agent-session-host-types'
import {
  beginSubmissionHandover,
  type StructuredAgentSessionPendingHandover
} from './structured-agent-session-handover'
import { assertStructuredAgentSessionInputReady } from './structured-agent-session-input-readiness'
import { providerStartupFailureFact } from '../startup/structured-agent-session-failure-text'
import {
  refusedStructuredAgentSessionStart,
  failedStructuredAgentSessionInputContinuation,
  type startThatFailedWhileQueued
} from '../startup/structured-agent-session-start-failure-row'
import { structuredAgentSessionEndedChildFailure } from '../termination/structured-agent-session-ended-child-failure'
import { sameProviderChild } from '../host/structured-agent-session-provider-child'
import { previousExitUnverifiableRefusal } from '../termination/structured-agent-session-child-close'

const neverReachedAgent = () => ({
  failure: agentSessionFailureFact('restartFailed', { neverReachedAgent: true })
})

type StartFailure = NonNullable<Awaited<ReturnType<typeof startThatFailedWhileQueued>>>

/** The scheduler's selected input keeps one handover while its exact child binding changes. */
export async function beginStructuredAgentSessionInputHandover(
  deps: StructuredAgentSessionDeliveryLoopDeps,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  awaitedChild: StructuredAgentSessionProviderChild,
  next: AgentJournalSubmission,
  isDisposed: () => boolean
): Promise<StructuredAgentSessionPendingHandover | null> {
  let binding = awaitedChild
  let recorder = deps.recordRanOptions?.(sessionId, binding.fence)
  const ownsInput = () => deps.sessions.get(sessionId) === session
  const isBound = () => deps.sessions.get(sessionId) === session && session.child === binding
  const isCurrent = () => isBound() && !binding.close
  const toolsRefresh = async () =>
    (await deps.launchToolsRefreshDue?.(sessionId, next.clientMessageId)) ?? 'not-due'
  const toolsDue = async () => (await toolsRefresh()) === 'due'
  const validate = (signal?: AbortSignal) =>
    assertStructuredAgentSessionInputReady({
      deps,
      sessionId,
      session,
      binding,
      next,
      disposed: isDisposed(),
      signal
    })
  try {
    await validate()
  } catch (error) {
    if (!(error instanceof StructuredAgentSessionInputNotAdmitted) || !error.outcome) {
      throw error
    }
    await session.journal.resolveDispatch({
      clientMessageId: next.clientMessageId,
      fence: binding.fence,
      ...error.outcome
    })
    return null
  }
  const failureTextContext = await deps.failureTextContext(sessionId)
  return beginSubmissionHandover(
    {
      sessionId,
      journal: session.journal,
      fence: awaitedChild.fence,
      adapter: deps.adapter,
      agents: deps.agents,
      failureTextContext: failureTextContext,
      record: () => deps.record(sessionId),
      turnContext: deps.turnContext,
      contextStateDirectory: deps.contextStateDirectory,

      admitFreshInput: async (enqueue, signal, prepare, kind = 'fresh') => {
        let admission: StructuredAgentSessionInputAdmission | undefined
        const invoked = deps.serialize(sessionId, async () => {
          await validate(signal)
          const body = kind === 'fresh' ? await prepare(binding.fence) : undefined
          await validate(signal)
          const mode = deps.immediatePermission?.(sessionId)
          if (
            mode &&
            (deps.adapter.permissionModeRequiresAcquisition?.(sessionId, mode) ??
              mode !== binding.permissionMode)
          ) {
            return { kind: 'acquire' as const, reason: 'permission' as const }
          }
          // A new turn after Orca changed the bot's tools starts a child that has them; a send that
          // joins work still owed goes to this child with the tools it has.
          // Pending too: an outgrown kept child gets no input until it can be replaced.
          if ((await toolsRefresh()) !== 'not-due') {
            return { kind: 'acquire' as const, reason: 'tools' as const }
          }
          const retained = await deps.retainedWork?.(sessionId, next.clientMessageId)
          await validate(signal)
          admission = enqueue(mode ?? 'own', retained === true, body)
          return admission
        })
        try {
          return await waitForPromiseWithSignal(invoked, signal)
        } catch (error) {
          // Enqueue is synchronous; Promise delivery must not turn an actual write into a withdrawal.
          if (admission?.kind === 'sent') {
            return admission
          }
          await validate(signal)
          throw error
        }
      },
      continueInput: async (signal, rebind, reason = 'auto') => {
        const failed = (
          cause: StartFailure['cause'],
          fence: number,
          startKey = next.clientMessageId
        ) =>
          failedStructuredAgentSessionInputContinuation(
            session.journal,
            failureTextContext,
            cause,
            fence,
            startKey
          )
        // Never reached a child; a kept child lacking the launch's tools gets nothing, so a retry works.
        const restartFailed = () =>
          deps.serialize(sessionId, () => failed(neverReachedAgent(), binding.fence))
        try {
          const mode = await waitForPromiseWithSignal(
            deps.serialize(sessionId, async () => {
              await validate(signal)
              return reason === 'tools' || reason === 'replaced'
                ? null
                : deps.immediatePermission?.(sessionId)
            }),
            signal
          )
          const transitionNeeded =
            mode &&
            (reason === 'auto' ||
              mode !== binding.permissionMode ||
              deps.adapter.permissionModeRequiresAcquisition?.(sessionId, mode) !== undefined)
          if (
            transitionNeeded &&
            deps.adapter.settlePermissionTransition &&
            !(await waitForPromiseWithSignal(
              deps.adapter.settlePermissionTransition({
                sessionId,
                fence: binding.fence,
                mode,
                signal
              }),
              signal
            ))
          ) {
            // oxlint-disable-next-line typescript/return-await -- this already records the failure; the catch must not record a second one
            return restartFailed()
          }
          // Outside the chat's lane, bounded: the kept child's replay acks on its own meanwhile.
          const held = reason === 'tools' ? await awaitToolsRefresh(toolsRefresh, signal) : null
          if (held === 'pending') {
            // oxlint-disable-next-line typescript/return-await -- this already records the failure; the catch must not record a second one
            return restartFailed()
          }
          const claim = await waitForPromiseWithSignal(
            deps.serialize(sessionId, async () => {
              await validate(signal)
              if (
                !ownsInput() ||
                !continuingStructuredAgentSessionInput(session.journal, next.clientMessageId)
              ) {
                throw new Error('input continuation no longer owns its submission')
              }
              const latest = deps.immediatePermission?.(sessionId)
              const permissionAcquire =
                (reason === 'auto' && latest === 'auto') ||
                (!!latest &&
                  (deps.adapter.permissionModeRequiresAcquisition?.(sessionId, latest) ??
                    latest !== binding.permissionMode))
              // Past the hold a replay stays acked, so only 'due' (never 'pending') replaces a child.
              const acquire =
                reason === 'tools' ? await toolsDue() : reason === 'replaced' || permissionAcquire
              if (!acquire) {
                return null
              }
              await (deps.stopPermissionTransitionChild
                ? deps.stopPermissionTransitionChild(sessionId)
                : deps.retireOutgrownChild(sessionId, next.clientMessageId))
              signal?.throwIfAborted()
              const ended = session.lastEndedChild
              if (
                !ownsInput() ||
                session.child ||
                !ended ||
                !sameProviderChild(ended, binding) ||
                !ended.rootGone ||
                ended.cause !== 'evict'
              ) {
                throw new Error('input continuation lost its provider binding')
              }
              return deps.startProviderChild(sessionId, next.clientMessageId)
            }),
            signal
          )
          if (!claim) {
            return { kind: 'ready', isCurrent }
          }
          const started = await waitForPromiseWithSignal(claim.outcome, signal)
          if (!started.ok) {
            // oxlint-disable-next-line typescript/return-await -- this already records the failure; the catch must not record a second one
            return deps.serialize(sessionId, () =>
              failed(
                started.aborted
                  ? { failure: agentSessionFailureFact('cancelled') }
                  : refusedStructuredAgentSessionStart(deps.record(sessionId), started).cause,
                deps.conversationFence(sessionId)
              )
            )
          }
          const child = deps.sessions.get(sessionId)?.child
          const rebound = await waitForPromiseWithSignal(
            deps.serialize(sessionId, async () => {
              signal?.throwIfAborted()
              const current = deps.sessions.get(sessionId)?.child
              if (
                !ownsInput() ||
                !current ||
                current !== child ||
                current.close ||
                current.phase !== 'ready'
              ) {
                const ended = session.lastEndedChild
                return failed(
                  (ended && (!child || sameProviderChild(ended, child))
                    ? structuredAgentSessionEndedChildFailure(ended)
                    : undefined) ?? { failure: agentSessionFailureFact('startFailed') },
                  child?.fence ?? deps.conversationFence(sessionId),
                  child?.generation ?? next.clientMessageId
                )
              }
              binding = current
              recorder = deps.recordRanOptions?.(sessionId, binding.fence)
              await rebind(current.fence)
              await validate(signal)
              return null
            }),
            signal
          )
          if (rebound) {
            return rebound
          }
          return { kind: 'ready', isCurrent }
        } catch (error) {
          if (error instanceof StructuredAgentSessionInputNotAdmitted && error.outcome) {
            return { kind: 'failed', fence: binding.fence, outcome: error.outcome }
          }
          if (signal?.aborted) {
            return deps.serialize(sessionId, () => {
              const ended = session.lastEndedChild
              return failed(
                (ended?.cause === 'exit'
                  ? structuredAgentSessionEndedChildFailure(ended)
                  : null) ?? {
                  failure: agentSessionFailureFact('cancelled')
                },
                deps.conversationFence(sessionId)
              )
            })
          }
          return deps.serialize(sessionId, () =>
            failed(
              binding.close && isBound()
                ? { refusal: previousExitUnverifiableRefusal() }
                : { failure: providerStartupFailureFact(error) },
              deps.conversationFence(sessionId)
            )
          )
        }
      },

      currentWork: () => deps.currentWork(sessionId),
      readWork: deps.readWork(sessionId),
      childWork: () => deps.readChildWork(sessionId),
      childWorkOpen: () => deps.childWorkOpen(sessionId),
      now: deps.now,
      acquireAborts: deps.acquireAborts,
      deliveryOrder: deps.deliveryOrder,
      workChanged: () => deps.workChanged?.(sessionId),
      holdClosedInput: (id, fence, cause) =>
        deps.holdClosedInput?.(sessionId, id, fence, cause) ?? Promise.resolve(),
      settleEndedInput: async (owner) => {
        if (session.lastEndedChild && sameProviderChild(session.lastEndedChild, binding)) {
          await deps.settleLeftovers?.(sessionId, owner)
        }
      },
      get recordRanOptions() {
        return recorder
      }
    },
    next,
    // Re-read right before the provider call, which runs outside the serialize.
    isCurrent,
    isBound
  )
}
