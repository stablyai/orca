import {
  botAutomationPrecheckEnv,
  type BotPrecheckHomeOf,
  type BotPrecheckRefusal
} from './bot-automation-precheck-env'
import { failedPrecheckResult, runAutomationPrecheck } from './precheck-runner'
import { isDeepStrictEqual } from 'node:util'
import type { Automation } from '#shared/automations/automation-definition'
import type {
  AutomationRun,
  AutomationPrecheckResult
} from '#shared/automations/history/automation-run'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import type { Store } from '../../persistence/loading-store/store'
import type { CancellableRunWriter } from '../run-history/run-writer'
import {
  AutomationRetryableStartError,
  type AutomationBotLauncher,
  type AutomationLauncher,
  type AutomationMainLauncher
} from '../launch/automation-launch'
import type { AutomationLaunchContext } from './automation-launch-runner'
import { AutomationDispatchRefusedError, runAutomationLaunch } from './automation-launch-runner'
import type {
  AutomationRepoRunTarget,
  AutomationRunTargetResult
} from '../ownership/run-target-resolution'
import type { AutomationBotRunTarget } from '../bot-run-target'
import { withAutomationRerunContext } from '../automation-rerun'
import {
  canDispatchTo,
  describeScheduledRefusal,
  describeWslRefusal,
  missedBeyondGrace,
  SCHEDULER_TICK_MS
} from './dispatch-refusal'
import {
  describeIndexLockRefusal,
  existingWorkspaceLockPlace
} from './existing-workspace-index-lock'
import {
  automationRunFailure,
  type AutomationRunFailure
} from '#shared/automations/history/automation-run-failure-copy'
import {
  isOrcadFencedAutomation,
  ORCAD_FENCED_AUTOMATION
} from '../ownership/orcad-fenced-automation'
import { earlierRunWaitsInChat } from './earlier-run-waits'
import { AutomationDispatchCancelledError } from './automation-dispatch-cancelled-error'
import { START_RETRY_DELAYS_MS } from '#shared/automations/scheduling/automation-start-retry'
import { NEW_WORK_PAUSED_REASON, isNewWorkPaused } from '#shared/settings/new-work-pause'

type RunTarget = Extract<AutomationRunTargetResult, { ok: true }>

type DispatchContext = Pick<
  AutomationLaunchContext,
  'runPrecheck' | 'finishPrecheck' | 'markDispatchResult' | 'watchRun' | 'onLaunchTimedOut'
> & {
  store: Store
  runs: CancellableRunWriter
  isActive(): boolean
  /** Read at each check: a window graph can close while the claim is acknowledged. */
  launcher(): AutomationLauncher | null
  botDispatcher: AutomationBotLauncher | null
  chatDispatcher?: AutomationLauncher | null
  resolveTarget(automation: Automation): AutomationRunTargetResult
  /** A claimed run skipped before launch; repeats of one refusal fold before the claim. */
  onRunRefused?(automation: Automation, error: string): void
}

function definition(automation: Automation) {
  const { lastRunAt: _last, updatedAt: _updated, nextRunAt: _next, ...configured } = automation
  return configured
}

function destination(target: RunTarget) {
  if ('bot' in target) {
    return { cwd: target.cwd, botId: target.bot.id, workspaceId: target.workspaceId }
  }
  return {
    cwd: target.cwd,
    repoId: target.repo.id,
    repoPath: target.repo.path,
    host: getRepoExecutionHostId(target.repo),
    setupId: target.setup?.id
  }
}

/** Whether an occurrence's first lock refusal would lose it: no retry comes within Grace and before the next occurrence. */
function refusalLosesRun(store: Store, automation: Automation, run: AutomationRun): boolean {
  if (run.trigger === 'manual') {
    return false
  }
  // An event never comes again, and a one-time run is removed once its retries end.
  if (run.trigger !== 'scheduled' || automation.once) {
    return true
  }
  const { scheduledFor } = run
  const attempts = store
    .listAutomationRuns(automation.id)
    .filter((entry) => entry.trigger === 'scheduled' && entry.scheduledFor === scheduledFor)
  if (attempts.some((entry) => entry.errorCode === 'gitIndexLocked')) {
    return false
  }
  const retryDelayMs = START_RETRY_DELAYS_MS[attempts.length - 1]
  if (retryDelayMs === undefined) {
    return true
  }
  const retryBy = Date.now() + retryDelayMs + SCHEDULER_TICK_MS
  const { automations } = store.parts
  return (
    automations.getLatestAutomationOccurrence(automation, retryBy) !== scheduledFor ||
    missedBeyondGrace({
      automation,
      scheduledFor,
      now: retryBy,
      wakeGateDelayMs: 0,
      spreadMs: automations.getAutomationScheduleSpreadMs(automation, scheduledFor)
    })
  )
}

/** Claim durably, then recheck everything that an acknowledgement wait can invalidate. */
export async function requestAutomationDispatch(
  ctx: DispatchContext,
  automation: Automation,
  run: AutomationRun,
  expectedTarget: AutomationRunTargetResult
): Promise<AutomationRun> {
  const expectedDefinition = structuredClone(definition(automation))
  const expectedDestination = expectedTarget.ok ? destination(expectedTarget) : undefined
  const readRun = (): AutomationRun => {
    if (!ctx.isActive()) {
      throw new AutomationDispatchCancelledError(
        'Orca stopped before this automation could launch.'
      )
    }
    const current = ctx.store.listAutomationRuns(automation.id).find((entry) => entry.id === run.id)
    if (!current || !ctx.store.listAutomations().some((entry) => entry.id === automation.id)) {
      throw new AutomationDispatchCancelledError(
        'The automation was removed before it could launch.'
      )
    }
    // A refusal row would change the fenced export; restart strands the run instead.
    if (isOrcadFencedAutomation(ctx.store, automation)) {
      throw new AutomationDispatchCancelledError(ORCAD_FENCED_AUTOMATION)
    }
    return current
  }
  const resolveCurrentTarget = (): AutomationRunTargetResult => {
    const current = ctx.store.listAutomations().find((entry) => entry.id === automation.id)
    if (!current || !isDeepStrictEqual(expectedDefinition, definition(current))) {
      return { ok: false, ...automationRunFailure('automationChanged') }
    }
    const target = ctx.resolveTarget(current)
    if (
      target.ok &&
      expectedDestination &&
      !isDeepStrictEqual(expectedDestination, destination(target))
    ) {
      return { ok: false, ...automationRunFailure('destinationChanged') }
    }
    return target
  }
  const refuse = (failure: AutomationRunFailure, retryable = false) => {
    ctx.onRunRefused?.(automation, failure.error)
    return ctx.runs.updateRun({
      runId: run.id,
      status: 'skipped_unavailable',
      workspaceId: run.workspaceId,
      ...(retryable ? { retryableStartFailure: true as const } : {}),
      ...failure
    })
  }
  const returnDurable = async (current: AutomationRun) => {
    await ctx.store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
    return current
  }

  run = readRun()
  if (run.status !== 'pending') {
    return returnDurable(run)
  }
  // Restart reconstructs both the definition and target from the edited automation.
  if (run.trigger === 'scheduled' && run.workspaceId !== automation.workspaceId) {
    return refuse(automationRunFailure('destinationChanged'))
  }
  let target = resolveCurrentTarget()
  const refusal = describeScheduledRefusal({
    target,
    canDispatch: canDispatchTo(
      {
        repo: Boolean(automation.surface === 'chat' ? ctx.chatDispatcher : ctx.launcher()),
        bot: Boolean(ctx.botDispatcher)
      },
      target
    )
  })
  if (refusal || !target.ok) {
    return refuse(refusal ?? automationRunFailure('noDispatchHost'))
  }
  // The distro may have stopped since the tick decided.
  const stopped = await describeWslRefusal(ctx.store, automation, run.trigger, target)
  if (stopped) {
    return refuse(stopped)
  }
  await ctx.runs.updateRun({
    runId: run.id,
    status: 'dispatching',
    workspaceId: automation.workspaceId,
    error: null
  })

  // Checked before the precheck: a one-shot precheck would not pass again on the retry.
  const lockPlace = existingWorkspaceLockPlace(ctx.store, automation, target)
  const lockRefusal =
    lockPlace && !refusalLosesRun(ctx.store, automation, run)
      ? await describeIndexLockRefusal(lockPlace)
      : null

  run = readRun()
  if (run.status !== 'dispatching') {
    return returnDurable(run)
  }
  target = resolveCurrentTarget()
  // A WSL move can start while the durable claim is pending.
  const lateRefusal = describeScheduledRefusal({ target, canDispatch: true })
  if (lateRefusal || !target.ok) {
    return refuse(lateRefusal ?? automationRunFailure('noDispatchHost'))
  }
  if (lockRefusal) {
    return refuse(lockRefusal, run.trigger === 'scheduled')
  }
  // Launch in main, rechecking what a long precheck can invalidate.
  const launchInMain = <Target extends RunTarget>(
    launchTarget: Target,
    dispatcher: AutomationMainLauncher<Target>,
    sameKind: (latest: RunTarget) => latest is Target
  ) =>
    runAutomationLaunch({
      ...ctx,
      automation,
      run,
      target: launchTarget,
      trackCompletion: ctx.runs.trackCompletion,
      // The status check and the store write share one synchronous step, so a settled run stays settled.
      transition: (result) => {
        const current = readRun()
        return current.status === 'dispatching'
          ? { applied: true, run: ctx.runs.updateRun({ runId: run.id, ...result }) }
          : { applied: false, run: returnDurable(current) }
      },
      // A stopped service or a removed automation reads as no longer dispatching.
      isDispatching: () => {
        try {
          return readRun().status === 'dispatching'
        } catch {
          return false
        }
      },
      dispatcher: async (request) => {
        // Resolve lazy launch modules before the final synchronous admission check so a pause/edit/stop cannot slip in across the import.
        await dispatcher.prepare?.()
        // The chat can hit a limit or a card while the precheck runs.
        if (
          run.trigger === 'scheduled' &&
          (await earlierRunWaitsInChat(ctx.store, automation, launchTarget))
        ) {
          throw new AutomationDispatchRefusedError(automationRunFailure('earlierRunQueued'))
        }
        if (readRun().status !== 'dispatching') {
          throw new AutomationDispatchCancelledError(
            'The run changed before its agent could launch.'
          )
        }
        if (run.trigger !== 'manual' && isNewWorkPaused(ctx.store.getSettings())) {
          // Unlike a refusal, this is tried again after the lift, by its Grace.
          throw new AutomationRetryableStartError(NEW_WORK_PAUSED_REASON)
        }
        const latestTarget = resolveCurrentTarget()
        if (!latestTarget.ok) {
          if ('bot' in launchTarget) {
            ctx.onRunRefused?.(automation, latestTarget.error)
          }
          // A bot paused or removed during the precheck skips the run, as it would at the claim.
          const { ok: _ok, ...failure } = latestTarget
          throw 'bot' in launchTarget
            ? new AutomationDispatchRefusedError(failure)
            : new AutomationDispatchCancelledError(latestTarget.error)
        }
        // Recheck WSL moves after a potentially long precheck so refusal remains a skip.
        const latestRefusal = describeScheduledRefusal({
          target: latestTarget,
          canDispatch: true
        })
        if (latestRefusal) {
          throw new AutomationDispatchRefusedError(latestRefusal)
        }
        // The destination check already refuses a changed kind; this narrows the type.
        if (!sameKind(latestTarget)) {
          throw new AutomationDispatchCancelledError(
            'The automation destination changed before this run could launch.'
          )
        }
        const prompt = withAutomationRerunContext(automation.prompt, run)
        return dispatcher({
          ...request,
          // A bot's launcher adds this itself, after the run's event.
          ...('bot' in launchTarget ? {} : { automation: { ...automation, prompt } }),
          target: latestTarget
        })
      }
    })
  if ('bot' in target) {
    return ctx.botDispatcher
      ? launchInMain(
          target,
          ctx.botDispatcher,
          (latest): latest is AutomationBotRunTarget => 'bot' in latest
        )
      : refuse(automationRunFailure('noDispatchHost'))
  }
  const dispatcher = automation.surface === 'chat' ? ctx.chatDispatcher : ctx.launcher()
  return dispatcher
    ? launchInMain(
        target,
        dispatcher,
        (latest): latest is AutomationRepoRunTarget => 'repo' in latest
      )
    : refuse(automationRunFailure('noDispatchHost'))
}

export async function runAutomationRequestPrecheck(
  store: Store,
  automationId: string,
  runId: string,
  resolveTarget: (automation: Automation) => AutomationRunTargetResult,
  signal: AbortSignal,
  botPrecheckHomeOf?: BotPrecheckHomeOf,
  botPrecheckRefusal?: BotPrecheckRefusal
): Promise<AutomationPrecheckResult | null> {
  const automation = store.listAutomations().find((entry) => entry.id === automationId)
  if (!automation) {
    throw new Error('Automation not found.')
  }
  const run = store.listAutomationRuns(automationId).find((entry) => entry.id === runId)
  if (!run) {
    throw new Error('Automation run not found.')
  }
  if (run.trigger !== 'scheduled' || !automation.precheck) {
    return null
  }
  const target = resolveTarget(automation)
  if (!target.ok) {
    return failedPrecheckResult(automation.precheck, Date.now(), target.error)
  }
  const refusal =
    automation.bot && 'bot' in target && botPrecheckRefusal?.(target.bot, automation.bot)
  if (refusal) {
    return failedPrecheckResult(automation.precheck, Date.now(), refusal)
  }
  // cmd.exe cannot start in a UNC folder and silently runs in C:\Windows instead.
  const localCwd =
    'repo' in target && isWslUncPath(target.cwd) && !isWslUncPath(target.repo.path)
      ? target.repo.path
      : target.cwd
  const botEnv =
    automation.bot && 'bot' in target && botPrecheckHomeOf
      ? botAutomationPrecheckEnv(target.bot, automation.bot, botPrecheckHomeOf)
      : undefined
  return await runAutomationPrecheck({
    precheck: automation.precheck,
    signal,
    target:
      automation.executionTargetType === 'ssh'
        ? { type: 'ssh', cwd: target.cwd, connectionId: automation.executionTargetId }
        : { type: 'local', cwd: localCwd },
    ...(botEnv && automation.executionTargetType !== 'ssh' ? { env: botEnv } : {})
  })
}
