import {
  accountSwitchRefreshDue,
  createFreshInputAdmission
} from './structured-agent-session-fresh-input-admission'
import { assertRestartKeptConversation } from './structured-agent-session-lost-conversation'
import { StructuredAgentSessionInputNotAdmitted } from './structured-agent-session-input-admission'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { continuingStructuredAgentSessionInput } from './structured-agent-session-handing-over'
import {
  awaitToolsRefresh,
  launchRefreshDue,
  type StructuredAgentSessionDeliveryLoopDeps
} from './structured-agent-session-delivery-loop-deps'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild
} from '../host/structured-agent-session-host-types'
import {
  beginSubmissionHandover,
  type StructuredAgentSessionPendingHandover
} from './structured-agent-session-handover'
import * as readiness from './structured-agent-session-input-readiness'
import { providerStartupFailureFact } from '../startup/structured-agent-session-failure-text'
import {
  refusedStructuredAgentSessionStart,
  failedStructuredAgentSessionInputContinuation,
  type startThatFailedWhileQueued
} from '../startup/structured-agent-session-start-failure-row'
import { structuredAgentSessionEndedChildFailure } from '../termination/structured-agent-session-ended-child-failure'
import { sameProviderChild } from '../host/structured-agent-session-provider-child'
import { previousExitUnverifiableRefusal } from '../termination/structured-agent-session-child-close'

const unreached = { failure: agentSessionFailureFact('restartFailed', { neverReachedAgent: true }) }

type StartFailure = NonNullable<Awaited<ReturnType<typeof startThatFailedWhileQueued>>>

/** The scheduler's selected input keeps one handover while its exact child binding changes. */
export async function beginStructuredAgentSessionInputHandover(
  deps: StructuredAgentSessionDeliveryLoopDeps,
  sessionId: string,
  session: StructuredAgentSessionHostSession,
  awaitedChild: StructuredAgentSessionProviderChild,
  next: AgentJournalSubmission & { liveTurnId?: string },
  isDisposed: () => boolean
): Promise<StructuredAgentSessionPendingHandover | null> {
  let binding = awaitedChild
  let recorder = deps.recordRanOptions?.(sessionId, binding.fence, next)
  const ownsInput = () => deps.sessions.get(sessionId) === session
  const isBound = () => deps.sessions.get(sessionId) === session && session.child === binding
  const isCurrent = () => isBound() && !binding.close
  const toolsRefresh = () => launchRefreshDue(deps, sessionId, next.clientMessageId)
  const toolsDue = async () => (await toolsRefresh()) === 'due'
  const accountDue = (signal?: AbortSignal) =>
    accountSwitchRefreshDue(deps, sessionId, next.clientMessageId, signal)
  const validate = (signal?: AbortSignal) =>
    readiness.assertStructuredAgentSessionInputReady({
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
    return readiness.rejectUnreadyInput(session, next, binding.fence, error.outcome, isDisposed())
  }
  const failureTextContext = await deps.failureTextContext(sessionId)
  return beginSubmissionHandover(
    {
      sessionId,
      journal: session.journal,
      fence: awaitedChild.fence,
      adapter: deps.adapter,
      agents: deps.agents,
      failureTextContext,
      record: () => deps.record(sessionId),
      turnContext: deps.turnContext,
      ...(deps.clearProviderHandoff
        ? { clearProviderHandoff: () => deps.clearProviderHandoff!(sessionId) }
        : {}),
      ...(deps.onMessageAdmitted ? { onMessageAdmitted: deps.onMessageAdmitted } : {}),
      ...(deps.captureTurnBaseline
        ? {
            captureTurnBaseline: (
              clientMessageId: string,
              signal?: AbortSignal,
              skipSnapshot?: boolean
            ) => deps.captureTurnBaseline!(sessionId, clientMessageId, signal, skipSnapshot)
          }
        : {}),
      ...(deps.childOnOtherAccount ? { accountRefreshDue: accountDue } : {}),

      admitFreshInput: createFreshInputAdmission(
        deps,
        sessionId,
        next,
        () => binding,
        validate,
        toolsRefresh
      ),
      continueInput: async (signal, rebind, reason = 'auto') => {
        const failed = (
          cause: StartFailure['cause'],
          fence: number,
          startKey = next.clientMessageId
        ) =>
          failedStructuredAgentSessionInputContinuation(
            session.journal,
            failureTextContext,
            next.usageLimitContinuation?.resetFromSwitch === false
              ? readiness.neverReachedAgent(cause)
              : cause,
            fence,
            startKey
          )
        // Never reached a child; a kept child lacking the launch's tools gets nothing, so a retry works.
        const restartFailed = () =>
          deps.serialize(sessionId, () => failed(unreached, binding.fence))
        try {
          const mode = await waitForPromiseWithSignal(
            deps.serialize(sessionId, async () => {
              await validate(signal)
              return reason === 'tools' || reason === 'replaced' || reason === 'account'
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
                reason === 'tools'
                  ? await toolsDue()
                  : reason === 'account'
                    ? await accountDue(signal)
                    : reason === 'replaced' || permissionAcquire
              if (!acquire) {
                return null
              }
              await (deps.stopPermissionTransitionChild && reason !== 'tools'
                ? deps.stopPermissionTransitionChild(sessionId, `input-${reason}`)
                : deps.retireOutgrownChild(sessionId, next.clientMessageId))
              signal?.throwIfAborted()
              // Work that began since the refresh fell due keeps its agent; admission decides again.
              if (reason === 'tools' && isCurrent()) {
                return null
              }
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
              return deps.startProviderChild(sessionId, next)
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
              await assertRestartKeptConversation(reason, next, sessionId, session, deps)
              recorder = deps.recordRanOptions?.(sessionId, binding.fence, next)
              await rebind(current.fence)
              await validate(signal)
              return null
            }),
            signal
          )
          return rebound ?? { kind: 'ready', isCurrent }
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
      quitting: isDisposed,
      holdClosedInput: (id, fence, cause) =>
        deps.holdClosedInput?.(sessionId, id, fence, cause) ?? Promise.resolve(),
      ...readiness.restartChecks(session, next),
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
