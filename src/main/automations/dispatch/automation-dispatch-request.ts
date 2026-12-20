import { failedPrecheckResult, runAutomationPrecheck } from './precheck-runner'
import { isDeepStrictEqual } from 'node:util'
import type { Automation } from '../../../shared/automations/automation-definition'
import { effectiveDeliverOnlyMaxLength } from '../../../shared/automations/deliver-only'
import { MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS } from '../../../shared/automations/launch/automation-precheck'
import type {
  AutomationRun,
  AutomationPrecheckResult
} from '../../../shared/automations/history/automation-run'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { Store } from '../../persistence/loading-store/store'
import type { CancellableRunWriter } from '../run-history/run-writer'
import type {
  AutomationBotLauncher,
  AutomationLauncher,
  AutomationMainLauncher
} from '../launch/automation-launch'
import type { AutomationLaunchContext } from './automation-launch-runner'
import { AutomationDispatchRefusedError, runAutomationLaunch } from './automation-launch-runner'
import type {
  AutomationRepoRunTarget,
  AutomationRunTargetResult
} from '../ownership/run-target-resolution'
import type { AutomationBotRunTarget } from '../bot-run-target'
import type { BotDeliverOnlyOutcome } from '../bot-deliver-only'
import {
  canDispatchTo,
  describeScheduledRefusal,
  describeStoppedWslDistroRefusal
} from './dispatch-refusal'
import {
  automationRunFailure,
  type AutomationRunFailure
} from '../../../shared/automations/history/automation-run-failure-copy'
import {
  isOrcadFencedAutomation,
  ORCAD_FENCED_AUTOMATION
} from '../ownership/orcad-fenced-automation'
import { AutomationDispatchCancelledError } from './automation-dispatch-cancelled-error'
import { wrapGuardedDeliverOnly } from './deliver-only-dispatch-guard'

export { AutomationDispatchCancelledError }

type RunTarget = Extract<AutomationRunTargetResult, { ok: true }>

type DispatchContext = Pick<
  AutomationLaunchContext,
  'runPrecheck' | 'markDispatchResult' | 'watchRun' | 'onLaunchTimedOut'
> & {
  store: Store
  runs: CancellableRunWriter
  isActive(): boolean
  /** Read at each check: a window graph can close while the claim is acknowledged. */
  launcher(): AutomationLauncher | null
  botDispatcher: AutomationBotLauncher | null
  botDeliverOnly?: (input: {
    automation: Automation
    run: AutomationRun
    target: AutomationBotRunTarget
    precheckResult: AutomationPrecheckResult
  }) => Promise<BotDeliverOnlyOutcome>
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
  const refuse = (failure: AutomationRunFailure) => {
    ctx.onRunRefused?.(automation, failure.error)
    return ctx.runs.updateRun({
      runId: run.id,
      status: 'skipped_unavailable',
      workspaceId: automation.workspaceId,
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
  // The distro may have stopped since the tick decided; a manual run may start it.
  const stopped =
    run.trigger === 'scheduled' ? await describeStoppedWslDistroRefusal(ctx.store, target) : null
  if (stopped) {
    return refuse(stopped)
  }
  await ctx.runs.updateRun({
    runId: run.id,
    status: 'dispatching',
    workspaceId: automation.workspaceId,
    error: null
  })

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
  // Launch in main, rechecking what a long precheck can invalidate.
  const launchInMain = <Target extends RunTarget>(
    launchTarget: Target,
    dispatcher: AutomationMainLauncher<Target>,
    sameKind: (latest: RunTarget) => latest is Target,
    deliverOnly?: AutomationLaunchContext<Target>['deliverOnly']
  ) => {
    const admitLatestTarget = (): Target => {
      if (readRun().status !== 'dispatching') {
        throw new AutomationDispatchCancelledError('The run changed before its agent could launch.')
      }
      const latestTarget = resolveCurrentTarget()
      if (!latestTarget.ok) {
        if ('bot' in launchTarget) {
          ctx.onRunRefused?.(automation, latestTarget.error)
        }
        const { ok: _ok, ...failure } = latestTarget
        throw 'bot' in launchTarget
          ? new AutomationDispatchRefusedError(failure)
          : new AutomationDispatchCancelledError(latestTarget.error)
      }
      const latestRefusal = describeScheduledRefusal({ target: latestTarget, canDispatch: true })
      if (latestRefusal) {
        throw new AutomationDispatchRefusedError(latestRefusal)
      }
      if (!sameKind(latestTarget)) {
        throw new AutomationDispatchCancelledError(
          'The automation destination changed before this run could launch.'
        )
      }
      return latestTarget
    }
    const guardedDeliverOnly = deliverOnly
      ? wrapGuardedDeliverOnly({
          automationId: automation.id,
          readLatestAutomation: () =>
            ctx.store.listAutomations().find((entry) => entry.id === automation.id),
          admitLatestTarget,
          deliverOnly
        })
      : undefined
    return runAutomationLaunch({
      ...ctx,
      ...(guardedDeliverOnly ? { deliverOnly: guardedDeliverOnly } : {}),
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
        return dispatcher({ ...request, target: admitLatestTarget() })
      }
    })
  }
  if ('bot' in target) {
    return ctx.botDispatcher
      ? launchInMain(
          target,
          ctx.botDispatcher,
          (latest): latest is AutomationBotRunTarget => 'bot' in latest,
          ctx.botDeliverOnly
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
  signal: AbortSignal
): Promise<AutomationPrecheckResult | null> {
  const automation = store.listAutomations().find((entry) => entry.id === automationId)
  if (!automation) {
    throw new Error('Automation not found.')
  }
  const run = store.listAutomationRuns(automationId).find((entry) => entry.id === runId)
  if (!run) {
    throw new Error('Automation run not found.')
  }
  const deliverOnlyConfig =
    automation.bot?.deliverOnly?.enabled === true ? automation.bot.deliverOnly : undefined
  const deliverOnly = deliverOnlyConfig !== undefined
  if ((!deliverOnly && run.trigger !== 'scheduled') || !automation.precheck) {
    return null
  }
  const target = resolveTarget(automation)
  if (!target.ok) {
    return failedPrecheckResult(automation.precheck, Date.now(), target.error)
  }
  return await runAutomationPrecheck({
    precheck: automation.precheck,
    signal,
    scrubBotTokens: deliverOnly,
    ...(deliverOnlyConfig
      ? {
          maxOutputChars: Math.max(
            MAX_AUTOMATION_PRECHECK_OUTPUT_CHARS,
            effectiveDeliverOnlyMaxLength(deliverOnlyConfig)
          )
        }
      : {}),
    target:
      automation.executionTargetType === 'ssh'
        ? { type: 'ssh', cwd: target.cwd, connectionId: automation.executionTargetId }
        : { type: 'local', cwd: target.cwd }
  })
}
