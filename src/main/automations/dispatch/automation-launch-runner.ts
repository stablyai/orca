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
import { AutomationRunLaunchError } from '../launch/automation-launch'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'
import {
  automationRunFailure,
  type AutomationRunFailure
} from '../../../shared/automations/history/automation-run-failure-copy'
import { parseWslDistroHold } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'

type RunTarget = Extract<AutomationRunTargetResult, { ok: true }>

/** Time a launch may take beyond its precheck before the run fails and frees its automation's queue. */
export const AUTOMATION_LAUNCH_BUDGET_MS = 10 * 60_000

/** The launch outlived its budget; a late result is dropped because the run is no longer dispatching. */
export class AutomationLaunchDeadlineError extends Error {}

function launchDeadlineMs(automation: Automation, run: AutomationRun): number {
  const precheckSeconds =
    run.trigger === 'scheduled' && automation.precheck ? automation.precheck.timeoutSeconds : 0
  return precheckSeconds * 1000 + AUTOMATION_LAUNCH_BUDGET_MS
}

function startLaunchDeadline(ms: number): { expired: Promise<never>; clear: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const minutes = Math.ceil(ms / 60_000)
      reject(
        new AutomationLaunchDeadlineError(
          `Orca could not start this run's agent within ${minutes} minutes, so the run was stopped to let later runs go ahead.`
        )
      )
    }, ms)
    timer.unref?.()
  })
  // Unobserved after a launch that beat the deadline.
  expired.catch(() => {})
  return { expired, clear: () => clearTimeout(timer) }
}

/** Never block the lane on an await that never settles; log a launch that lands after the run failed. */
function raceLaunchDeadline<T>(work: Promise<T>, expired: Promise<never>): Promise<T> {
  return Promise.race([work, expired]).catch((error: unknown) => {
    if (error instanceof AutomationLaunchDeadlineError) {
      void work.then(
        () => console.warn('[automations] a launch finished after its run timed out'),
        () => {}
      )
    }
    throw error
  })
}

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
  runPrecheck: () => Promise<AutomationPrecheckResult | null>
  markDispatchResult: (result: AutomationDispatchResult) => Promise<AutomationRun>
  watchRun: (run: AutomationRun) => void
  /** The run failed because its launch outlived the deadline, so its owner hears of it. */
  onLaunchTimedOut?: () => void
}

/** Record dispatch refusals as skips. */
export class AutomationDispatchRefusedError extends Error {
  constructor(readonly failure: AutomationRunFailure) {
    super(failure.error)
  }
}

function describeDispatchError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A launch the runtime held for a stopped WSL distro is a retryable skip, not a crash (E9). */
function heldForStoppedWslDistro(error: unknown): AutomationRunFailure | null {
  const hold = parseWslDistroHold(describeDispatchError(error))
  return hold ? automationRunFailure('wslDistroStopped', { distro: hold.distro }) : null
}

export async function runAutomationLaunch<Target extends RunTarget>(
  ctx: AutomationLaunchContext<Target>
): Promise<AutomationRun> {
  const { automation, run } = ctx
  const deadline = startLaunchDeadline(launchDeadlineMs(automation, run))
  try {
    return await launchBeforeDeadline(ctx, deadline.expired)
  } finally {
    deadline.clear()
  }
}

async function launchBeforeDeadline<Target extends RunTarget>(
  ctx: AutomationLaunchContext<Target>,
  expired: Promise<never>
): Promise<AutomationRun> {
  const { automation, run, target } = ctx
  let precheckResult: AutomationPrecheckResult | null
  try {
    precheckResult =
      run.trigger === 'scheduled' && automation.precheck
        ? await raceLaunchDeadline(ctx.runPrecheck(), expired)
        : null
  } catch (error) {
    if (!(error instanceof AutomationLaunchDeadlineError)) {
      throw error
    }
    return timedOut(
      ctx,
      ctx.transition({
        status: 'dispatch_failed',
        workspaceId: automation.workspaceId,
        error: error.message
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
  try {
    launch = await raceLaunchDeadline(ctx.dispatcher({ automation, run, target }), expired)
  } catch (error) {
    const refusal =
      error instanceof AutomationDispatchRefusedError
        ? error.failure
        : heldForStoppedWslDistro(error)
    const failed = ctx.transition({
      status: refusal ? 'skipped_unavailable' : 'dispatch_failed',
      workspaceId: automation.workspaceId,
      ...(error instanceof AutomationRunLaunchError ? error.target : {}),
      // A partial start produced the agent's terminal or session before failing, so it
      // counts as launched at the dispatch-start time.
      ...(error instanceof AutomationRunLaunchError && openedAgent(error.target)
        ? { launchedAt: dispatchedAt }
        : {}),
      ...(automation.surface === 'chat' ? { dispatchedAt, precheckResult } : {}),
      ...(refusal ?? { error: describeDispatchError(error) })
    })
    return error instanceof AutomationLaunchDeadlineError ? timedOut(ctx, failed) : failed.run
  }
  const launchRunTarget = launchRunTargetOf(launch)
  if (launch.delivery) {
    // A startup dialog can hold delivery, so link the terminal while the run is still dispatching.
    const linked = ctx.transition({
      status: 'dispatching',
      ...launchRunTarget,
      launchedAt: dispatchedAt
    })
    if (!linked.applied) {
      return linked.run
    }
    linked.run.catch((error: unknown) => {
      console.warn('[automations] failed to record the opened run terminal:', error)
    })
    const { error } = await launch.delivery
    if (error !== null) {
      return ctx.transition({
        status: 'dispatch_failed',
        ...launchRunTarget,
        launchedAt: dispatchedAt,
        error
      }).run
    }
  }
  const updated = ctx.transition({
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
  if (!updated.applied) {
    return updated.run
  }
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
    void launch.completion
      .then(
        (completion) =>
          ctx.markDispatchResult({
            runId: run.id,
            status: completion.status,
            ...launchRunTarget,
            precheckResult,
            outputSnapshot: completion.outputSnapshot ?? null,
            error: completion.error ?? null,
            errorCode: completion.errorCode ?? null,
            errorParams: completion.errorParams ?? null
          }),
        (error) =>
          ctx.markDispatchResult({
            runId: run.id,
            status: 'dispatch_failed',
            ...launchRunTarget,
            error: describeDispatchError(error)
          })
      )
      .catch((error) => console.error('[automations] Failed to persist run completion:', error))
  }
  return updated.run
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
  return {
    sessionKind: launch.sessionKind ?? 'terminal',
    chatSessionId: launch.chatSessionId ?? null,
    workspaceId: launch.workspaceId,
    workspaceDisplayName: launch.workspaceDisplayName ?? null,
    terminalSessionId: launch.terminalSessionId,
    terminalPaneKey: launch.terminalPaneKey ?? null,
    terminalPtyId: launch.terminalPtyId ?? null
  }
}
