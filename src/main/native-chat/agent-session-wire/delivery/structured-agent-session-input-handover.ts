import {
  accountSwitchRefreshDue,
  createFreshInputAdmission
} from './structured-agent-session-fresh-input-admission'
import { effectiveHandoverExecutionOptions } from './structured-agent-session-handover-dispatch'
import { assertRestartKeptConversation } from './structured-agent-session-lost-conversation'
import { StructuredAgentSessionInputNotAdmitted } from './structured-agent-session-input-admission'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { continuingStructuredAgentSessionInput } from './structured-agent-session-handing-over'
import {
  awaitToolsRefresh,
  capturePermissionReplacementGuard,
  launchRefreshDue,
  structuredAgentSessionChildOwesPermissionFollowUp,
  structuredAgentSessionPermissionRequiresAcquisition,
  type StructuredAgentSessionDeliveryLoopDeps
} from './structured-agent-session-delivery-loop-deps'
import { liveInputNotDelivered } from '../providers/structured-agent-session-dispatch-input'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild
} from '../host/structured-agent-session-host-types'
import {
  beginSubmissionHandover,
  type StructuredAgentSessionPendingHandover
} from './structured-agent-session-handover'
import {
  assertStructuredAgentSessionInputReady,
  rejectUnreadyInput,
  settleRestartSelection
} from './structured-agent-session-input-readiness'
import { providerStartupFailureFact } from '../startup/structured-agent-session-failure-text'
import {
  refusedStructuredAgentSessionStart,
  failedStructuredAgentSessionInputContinuation,
  type startThatFailedWhileQueued
} from '../startup/structured-agent-session-start-failure-row'
import { noteRefusedModels } from '../recovery/structured-agent-session-outgrown-child'
import { structuredAgentSessionEndedChildFailure } from '../termination/structured-agent-session-ended-child-failure'
import { chosenAccountInputRefusal } from '../acquisition/structured-agent-session-chosen-account'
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
  const toolsRefresh = () => {
    const options = effectiveHandoverExecutionOptions(deps.record(sessionId), next)
    return launchRefreshDue(deps, sessionId, next.clientMessageId, options)
  }
  const toolsDue = async () => (await toolsRefresh()) === 'due'
  const accountDue = (signal?: AbortSignal) =>
    accountSwitchRefreshDue(deps, sessionId, next, signal)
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
    return rejectUnreadyInput(session, next, binding.fence, error.outcome, isDisposed())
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
      wrongAccount: () =>
        chosenAccountInputRefusal(deps.chosenAccounts, deps.record(sessionId), binding.accountHome),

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
            session,
            next.clientMessageId,
            failureTextContext,
            cause,
            fence,
            startKey
          )
        // Never reached a child; a kept child lacking the launch's tools gets nothing, so a retry works.
        const restartFailed = () =>
          deps.serialize(sessionId, () => failed(unreached, binding.fence))
        try {
          const guardPermissionWork =
            reason === 'permission' || reason === 'replaced' || reason === 'auto'
          const settlesPermission = () =>
            deps.adapter.settlesPermissionTransition?.(sessionId) ??
            deps.adapter.settlePermissionTransition !== undefined
          const liveWorkBlocksReplacement = () =>
            deps.childWorkOpen(sessionId) ||
            (!settlesPermission() &&
              (deps.adapter.holdsDispatch?.(sessionId) === true ||
                [...(session.child?.heldSends?.() ?? [])].some(
                  (message) => message !== next.clientMessageId
                )))
          const waitForWorkChange = (sinceVersion: number) =>
            deps.permissionReplacementWait
              ? deps.permissionReplacementWait.wait(sessionId, sinceVersion, signal)
              : waitForPromiseWithSignal(new Promise((r) => setTimeout(r, 25)), signal)
          const permissionReplacementNeeded = (): boolean => {
            if (reason === 'replaced') {
              return true
            }
            const latest = deps.immediatePermission?.(sessionId)
            return (
              (reason === 'auto' && latest === 'auto') ||
              (!!latest &&
                structuredAgentSessionPermissionRequiresAcquisition(
                  deps.adapter,
                  sessionId,
                  binding.permissionMode,
                  latest
                ))
            )
          }
          const owesFollowUp = () =>
            structuredAgentSessionChildOwesPermissionFollowUp(
              deps,
              sessionId,
              session.params.provider
            )

          // Wait for running background work before interrupting turns or replacing the child.
          let mode: ReturnType<NonNullable<typeof deps.immediatePermission>> | null = null
          for (;;) {
            const precheck = await waitForPromiseWithSignal(
              deps.serialize(sessionId, async () => {
                await validate(signal)
                if (guardPermissionWork && !permissionReplacementNeeded()) {
                  return { kind: 'mode' as const, mode: null }
                }
                if (
                  guardPermissionWork &&
                  (liveWorkBlocksReplacement() || (await owesFollowUp()))
                ) {
                  return {
                    kind: 'wait' as const,
                    waitVersion: deps.permissionReplacementWait?.version(sessionId) ?? 0
                  }
                }
                if (
                  guardPermissionWork &&
                  deps.adapter.permissionReplacementUnverifiable?.(sessionId) === true
                ) {
                  return { kind: 'unverifiable' as const }
                }
                return {
                  kind: 'mode' as const,
                  mode:
                    reason === 'tools' || reason === 'replaced' || reason === 'account'
                      ? null
                      : (deps.immediatePermission?.(sessionId) ?? null)
                }
              }),
              signal
            )
            if (precheck.kind === 'unverifiable') {
              return { kind: 'failed', fence: binding.fence, outcome: liveInputNotDelivered() }
            }
            if (precheck.kind === 'wait') {
              await waitForWorkChange(precheck.waitVersion)
              continue
            }
            mode = precheck.mode
            break
          }
          const transitionNeeded =
            mode !== null &&
            (reason === 'auto' ||
              structuredAgentSessionPermissionRequiresAcquisition(
                deps.adapter,
                sessionId,
                binding.permissionMode,
                mode
              ) ||
              deps.adapter.permissionModeRequiresAcquisition?.(sessionId, mode) !== undefined)
          if (
            mode !== null &&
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
          let claim: Awaited<ReturnType<typeof deps.startProviderChild>> | null = null
          for (;;) {
            const step = await waitForPromiseWithSignal(
              deps.serialize(sessionId, async () => {
                await validate(signal)
                if (
                  !ownsInput() ||
                  !continuingStructuredAgentSessionInput(session.journal, next.clientMessageId)
                ) {
                  throw new Error('input continuation no longer owns its submission')
                }
                // Past the hold a replay stays acked, so only 'due' (never 'pending') replaces a child.
                const acquire =
                  reason === 'tools'
                    ? await toolsDue()
                    : reason === 'account'
                      ? await accountDue(signal)
                      : permissionReplacementNeeded()
                if (!acquire) {
                  return { kind: 'done' as const, claim: null }
                }
                if (
                  guardPermissionWork &&
                  (liveWorkBlocksReplacement() || (await owesFollowUp()))
                ) {
                  return {
                    kind: 'wait' as const,
                    waitVersion: deps.permissionReplacementWait?.version(sessionId) ?? 0
                  }
                }
                if (
                  guardPermissionWork &&
                  deps.adapter.permissionReplacementUnverifiable?.(sessionId) === true
                ) {
                  return { kind: 'unverifiable' as const }
                }
                const onlyIf = guardPermissionWork
                  ? await capturePermissionReplacementGuard(
                      deps,
                      sessionId,
                      session,
                      binding,
                      liveWorkBlocksReplacement
                    )
                  : undefined
                await (deps.stopPermissionTransitionChild && reason !== 'tools'
                  ? deps.stopPermissionTransitionChild(sessionId, `input-${reason}`, next, onlyIf)
                  : deps.retireOutgrownChild(sessionId, next.clientMessageId, next))
                signal?.throwIfAborted()
                if (guardPermissionWork && isCurrent()) {
                  return deps.adapter.permissionReplacementUnverifiable?.(sessionId) === true
                    ? { kind: 'unverifiable' as const }
                    : liveWorkBlocksReplacement() || (await owesFollowUp())
                      ? {
                          kind: 'wait' as const,
                          waitVersion: deps.permissionReplacementWait?.version(sessionId) ?? 0
                        }
                      : { kind: 'retry-ingress' as const }
                }
                // Work that began since the refresh fell due keeps its agent; admission decides again.
                if (reason === 'tools' && isCurrent()) {
                  return { kind: 'done' as const, claim: null }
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
                return {
                  kind: 'done' as const,
                  claim: await deps.startProviderChild(sessionId, next)
                }
              }),
              signal
            )
            if (step.kind === 'unverifiable') {
              return { kind: 'failed', fence: binding.fence, outcome: liveInputNotDelivered() }
            }
            if (step.kind === 'wait') {
              await waitForWorkChange(step.waitVersion)
              continue
            }
            if (step.kind === 'retry-ingress') {
              await waitForPromiseWithSignal(new Promise((r) => setTimeout(r, 15)), signal)
              continue
            }
            claim = step.claim
            break
          }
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
      settled: (id, refusedModel) => {
        noteRefusedModels(binding, refusedModel ? [refusedModel] : undefined)
        settleRestartSelection(session, id)
      },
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
