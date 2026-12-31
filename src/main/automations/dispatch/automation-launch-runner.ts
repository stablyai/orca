import type { Automation } from '../../../shared/automations/automation-definition'
import type {
  AutomationDispatchResult,
  AutomationPrecheckResult,
  AutomationRun
} from '../../../shared/automations/history/automation-run'
import {
  didAutomationPrecheckPass,
  formatAutomationPrecheckFailure
} from '../../../shared/automations/launch/automation-precheck'
import type { AutomationMainLauncher, AutomationLaunch } from '../launch/automation-launch'
import {
  AutomationRetryableStartError,
  AutomationRunLaunchError
} from '../launch/automation-launch'
import { keptProviderRelayUnreachableWithin } from '../../provider-relay/provider-relay-kept-rebind'
import { BotSessionRefusedError } from '../../bots/chats/bot-session-refused-error'
import { wireRefusalFailureCode } from '../../bots/turns/bot-turn-failure-fields'
import { wireRefusalIsTransientStartFailure } from '../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'
import {
  automationRunFailure,
  type AutomationRunExtraFailureCode,
  type AutomationRunFailure
} from '../../../shared/automations/history/automation-run-failure-copy'
import { parseWslDistroHold } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import { errorMessage } from '../../../shared/errors/error-message'
import { AwakeDeadlineError, withinAwakeDeadline } from '../../power/awake-deadline'
import { dispatchStep, precheckStep, type AutomationLaunchStep } from './automation-launch-steps'
import { createAutomationLaunchGate } from '../launch/automation-launch-gate'
import type { TrackRunCompletion } from '../run-history/run-writer'

type RunTarget = Extract<AutomationRunTargetResult, { ok: true }>

export type AutomationLaunchContext<Target extends RunTarget = RunTarget> = {
  automation: Automation
  run: AutomationRun
  target: Target
  dispatcher: AutomationMainLauncher<Target>
  /** Write only while this dispatch still owns a dispatching run; throws AutomationDispatchCancelledError once the service or automation is gone. */
  transition: (result: Omit<AutomationDispatchResult, 'runId'>) => {
    applied: boolean
    run: Promise<AutomationRun>
  }
  runPrecheck: (signal: AbortSignal) => Promise<AutomationPrecheckResult | null>
  finishPrecheck: () => Promise<void>
  markDispatchResult: (result: AutomationDispatchResult) => Promise<AutomationRun>
  watchRun: (run: AutomationRun) => void
  /** The run still waits on this launch; read synchronously. */
  isDispatching: () => boolean
  /** A launch step outlived its limit and the run failed, so its owner hears of it. */
  onLaunchTimedOut?: () => void
  /** A cancel accepted while the bot turn runs closes the gate, so its result is never delivered. */
  trackCompletion: TrackRunCompletion
}

/** Record dispatch refusals as skips. */
export class AutomationDispatchRefusedError extends Error {
  constructor(readonly failure: AutomationRunFailure) {
    super(failure.error)
  }
}

/** A launch the runtime held for a stopped WSL distro is a retryable skip, not a crash. */
function heldForStoppedWslDistro(error: unknown): AutomationRunFailure | null {
  const hold = parseWslDistroHold(errorMessage(error))
  return hold ? automationRunFailure('wslDistroStopped', { distro: hold.distro }) : null
}

/** A step that outlived its limit fails the run; what the step would still do is withdrawn. */
function withinStep<T>(work: Promise<T>, step: AutomationLaunchStep): Promise<T> {
  return withinAwakeDeadline(work, step.limitMs, step.failure.error)
}

export async function runAutomationLaunch<Target extends RunTarget>(
  ctx: AutomationLaunchContext<Target>
): Promise<AutomationRun> {
  const { automation, run, target } = ctx
  let dispatched = false
  // A late wake-up of a timed-out step finds the gate closed, so it never starts, sends or posts.
  const gate = createAutomationLaunchGate(() => dispatched || ctx.isDispatching())
  let precheckResult: AutomationPrecheckResult | null
  const precheck =
    run.trigger === 'scheduled' && automation.precheck
      ? precheckStep(automation.precheck.timeoutSeconds)
      : null
  try {
    precheckResult = precheck
      ? await withinStep(ctx.runPrecheck(gate.signal), precheck)
          .catch((error: unknown) => {
            // Stops a timed-out SSH check even while a removal is still saving.
            gate.withdraw()
            throw error
          })
          .finally(ctx.finishPrecheck)
      : null
  } catch (error) {
    if (!(error instanceof AwakeDeadlineError) || !precheck) {
      throw error
    }
    return timedOut(
      ctx,
      ctx.transition({
        status: 'dispatch_failed',
        workspaceId: automation.workspaceId,
        ...precheck.failure
      })
    )
  }
  if (precheckResult && !didAutomationPrecheckPass(precheckResult)) {
    return ctx.transition({
      status: 'skipped_precheck',
      workspaceId: automation.workspaceId,
      precheckResult,
      error: formatAutomationPrecheckFailure(precheckResult)
    }).run
  }
  let launch: AutomationLaunch
  // The agent can finish before launch returns.
  const dispatchedAt = Date.now()
  const handOff = dispatchStep(automation, 'bot' in target)
  try {
    launch = await withinStep(ctx.dispatcher({ automation, run, target, gate }), handOff)
  } catch (error) {
    // Its own limit, or a wait inside it on one (the chat host install), ran out.
    const expired = error instanceof AwakeDeadlineError
    // The agent already took the prompt; only optional lookups after that were slow.
    const accepted = expired ? gate.accepted() : null
    if (!accepted) {
      if (expired) {
        gate.withdraw()
      }
      const refusal =
        error instanceof AutomationDispatchRefusedError
          ? error.failure
          : heldForStoppedWslDistro(error)
      const retryableStart =
        !refusal &&
        (error instanceof AutomationRetryableStartError ||
          keptProviderRelayUnreachableWithin(error) ||
          (error instanceof BotSessionRefusedError &&
            wireRefusalIsTransientStartFailure(error.data.refusal)))
      const launchFailure = error instanceof AutomationRunLaunchError ? error.failure : undefined
      const fallbackErrorCode =
        !refusal && !expired && !launchFailure ? typedLaunchErrorCode(error) : undefined
      const failed = ctx.transition({
        status: refusal ? 'skipped_unavailable' : 'dispatch_failed',
        workspaceId: automation.workspaceId,
        ...(error instanceof AutomationRunLaunchError ? error.target : {}),
        // A partial start produced the agent's terminal or session before failing, so it
        // counts as launched at the dispatch-start time.
        ...(error instanceof AutomationRunLaunchError && openedAgent(error.target)
          ? { launchedAt: dispatchedAt }
          : {}),
        ...(retryableStart
          ? { notStarted: true as const, retryableStartFailure: true as const }
          : {}),
        ...(automation.surface === 'chat' ? { dispatchedAt } : {}),
        precheckResult,
        ...(refusal ??
          (expired ? handOff.failure : launchFailure) ?? {
            error: errorMessage(error),
            ...(fallbackErrorCode ? { errorCode: fallbackErrorCode } : {})
          })
      })
      return expired ? timedOut(ctx, failed) : failed.run
    }
    launch = accepted
  }
  const launchRunTarget = launchRunTargetOf(launch)
  if (launch.delivery) {
    // A startup dialog can hold delivery, so link the terminal while the run is still dispatching.
    const linked = ctx.transition({
      status: 'dispatching',
      ...launchRunTarget,
      launchedAt: dispatchedAt,
      // Why: a failed prompt delivery below must not lose the precheck that already passed.
      precheckResult
    })
    if (!linked.applied) {
      return linked.run
    }
    linked.run.catch((error: unknown) => {
      console.warn('[automations] failed to record the opened run terminal:', error)
    })
    const delivery = await launch.delivery
    if (delivery.error !== null) {
      return ctx.transition({
        status: 'dispatch_failed',
        ...launchRunTarget,
        launchedAt: dispatchedAt,
        error: delivery.error,
        ...(delivery.errorCode ? { errorCode: delivery.errorCode } : {}),
        ...(delivery.errorParams ? { errorParams: delivery.errorParams } : {}),
        ...(delivery.providerDetail ? { providerDetail: delivery.providerDetail } : {})
      }).run
    }
  }
  let updated: ReturnType<typeof ctx.transition> | undefined
  try {
    updated = ctx.transition({
      status: 'dispatched',
      dispatchedAt,
      launchedAt: dispatchedAt,
      ...launchRunTarget,
      // Watched completions omit the precheck result.
      ...(precheckResult ? { precheckResult } : {}),
      ...(launch.setupSkippedReason ? { setupSkippedReason: launch.setupSkippedReason } : {}),
      ...(launch.setupSkippedContent ? { setupSkippedContent: launch.setupSkippedContent } : {}),
      error: null
    })
  } finally {
    // The run was cancelled or removed first, so nothing will read this launch's completion.
    if (!updated?.applied) {
      gate.withdraw()
    }
  }
  if (!updated.applied) {
    return updated.run
  }
  dispatched = true
  // Start observation without waiting for persistence acknowledgement.
  if (!launch.completion) {
    ctx.watchRun({
      ...run,
      ...launchRunTarget,
      status: 'dispatched',
      dispatchedAt,
      error: null
    })
  } else {
    const untrack = ctx.trackCompletion(run.id, gate.withdraw)
    // Keeps the recorded chat: a queued prompt may have moved to a replacement Home since launch.
    const completionTarget = launchPlaceOf(launch)
    void launch.completion
      .then(
        (completion) =>
          ctx.markDispatchResult({
            runId: run.id,
            status: completion.status,
            ...completionTarget,
            precheckResult,
            outputSnapshot: completion.outputSnapshot ?? null,
            error: completion.error ?? null,
            errorCode: completion.errorCode ?? null,
            errorParams: completion.errorParams ?? null,
            providerDetail: completion.providerDetail ?? null,
            ...(completion.notStarted ? { notStarted: true as const } : {}),
            ...(completion.retryableStartFailure ? { retryableStartFailure: true as const } : {})
          }),
        (error) => {
          const failure = error instanceof AutomationRunLaunchError ? error.failure : undefined
          const errorCode = failure?.errorCode ?? typedLaunchErrorCode(error)
          return ctx.markDispatchResult({
            runId: run.id,
            status: 'dispatch_failed',
            ...completionTarget,
            error: failure?.error ?? errorMessage(error),
            ...(errorCode ? { errorCode } : {}),
            ...(failure?.errorParams ? { errorParams: failure.errorParams } : {}),
            ...(failure?.providerDetail ? { providerDetail: failure.providerDetail } : {})
          })
        }
      )
      .finally(untrack)
      .catch((error) => console.error('[automations] Failed to persist run completion:', error))
  }
  return updated.run
}

function typedLaunchErrorCode(error: unknown): AutomationRunExtraFailureCode | undefined {
  if (error instanceof AutomationRetryableStartError) {
    return error.errorCode ?? 'transientStartFailure'
  }
  if (error instanceof BotSessionRefusedError) {
    return wireRefusalFailureCode(error.data.refusal)
  }
  if (keptProviderRelayUnreachableWithin(error)) {
    return 'providerRelayUnreachable'
  }
  return undefined
}

function timedOut(
  ctx: Pick<AutomationLaunchContext, 'onLaunchTimedOut'>,
  failed: ReturnType<AutomationLaunchContext['transition']>
): Promise<AutomationRun> {
  if (failed.applied) {
    ctx.onLaunchTimedOut?.()
  }
  return failed.run
}

/** The launch got as far as producing the agent's terminal or chat session. */
function openedAgent(target: AutomationLaunch | undefined): boolean {
  return Boolean(
    target && (target.terminalPaneKey || target.terminalSessionId || target.chatSessionId)
  )
}

function launchRunTargetOf(launch: AutomationLaunch) {
  return { ...launchPlaceOf(launch), chatSessionId: launch.chatSessionId ?? null }
}

function launchPlaceOf(launch: AutomationLaunch) {
  return {
    sessionKind: launch.sessionKind ?? 'terminal',
    workspaceId: launch.workspaceId,
    workspaceDisplayName: launch.workspaceDisplayName ?? null,
    terminalSessionId: launch.terminalSessionId,
    terminalPaneKey: launch.terminalPaneKey ?? null,
    terminalPtyId: launch.terminalPtyId ?? null
  }
}
