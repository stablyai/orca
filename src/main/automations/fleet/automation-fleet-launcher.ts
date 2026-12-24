import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Bot } from '../../../shared/bot-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationLaunch, AutomationMainLauncher } from '../launch/automation-launch'
import {
  effectiveRunsOn,
  type AutomationRunPlacement,
  type AutomationRunsOn
} from '../../../shared/automations/automation-runs-on'
import {
  automationRunFailure,
  type AutomationRunFailure
} from '../../../shared/automations/history/automation-run-failure-copy'
import { isWorkerFleetOn } from '../../runtime/orchestration/federation/worker-fleet-switch'
import { AutomationDispatchRefusedError } from '../dispatch/automation-launch-runner'
import type { FleetRunRequest, FleetRunStarted } from './automation-fleet-start'
import { FleetRunNotPlacedError } from './automation-fleet-errors'
import type { FleetRunOutcome } from './automation-fleet-watch'

type Completion = NonNullable<AutomationLaunch['completion']> extends Promise<infer T> ? T : never

export type FleetLauncherDeps = {
  runtime: Pick<OrcaRuntimeService, 'requireStore'>
  /** The bot a bot automation runs as, for its own "Runs on" choice. */
  botOf: (automation: Automation) => Pick<Bot, 'runsOn' | 'permissionMode' | 'launch'> | null
  start: (request: FleetRunRequest) => Promise<FleetRunStarted>
  watch: (placement: AutomationRunPlacement) => Promise<FleetRunOutcome>
}

type LaunchRequest<Target> = Parameters<AutomationMainLauncher<Target>>[0]

/**
 * A fleet start carries the prompt only, not a bot's acts-for, permission mode or launch settings,
 * so a bot run that depends on any of them stays here, where they are enforced.
 */
function botRunStaysHere(
  request: { automation: Automation; run: { trigger: string } },
  bot: Pick<Bot, 'permissionMode' | 'launch'> | null
): boolean {
  const target = request.automation.bot
  if (!target) {
    return false
  }
  return (
    !bot ||
    Boolean(target.home) ||
    request.run.trigger === 'event' ||
    bot.permissionMode !== undefined ||
    bot.launch !== undefined
  )
}

/**
 * A worker applies the fleet's own setup policy, as for `worker-start --on`; an automation whose
 * owner chose run or skip, or pinned approved setup content, keeps that choice by running here.
 */
function setupStaysHere(automation: Automation): boolean {
  return (
    (automation.setupDecision !== undefined && automation.setupDecision !== 'inherit') ||
    automation.setupTrustHash !== undefined
  )
}

/** A fleet start carries the agent only: its own arguments, permission mode or launch setup hold here. */
function launchStaysHere(automation: Automation): boolean {
  return (
    automation.launchPreferences !== undefined ||
    automation.launchSetup !== undefined ||
    Boolean(automation.agentArgs?.trim()) ||
    Boolean(automation.extraAgentArgs?.trim())
  )
}

function promptOf(automation: Automation): string {
  return automation.prompt
}

function outcomeCompletion(
  placement: AutomationRunPlacement,
  outcome: Exclude<FleetRunOutcome, { kind: 'lost' }>
): Completion {
  const snapshot = (report: string | null) =>
    report
      ? { format: 'plain_text' as const, content: report, capturedAt: Date.now(), truncated: false }
      : null
  switch (outcome.kind) {
    case 'completed':
      return { status: 'completed', outputSnapshot: snapshot(outcome.report), error: null }
    case 'failed':
      return {
        status: 'dispatch_failed',
        ...automationRunFailure('fleetWorkerFailed', {
          host: placement.host,
          reason: outcome.reason
        })
      }
  }
}

/**
 * Follows a placed run to its end. A lost worker fails the attempt with why; while the run allows
 * retries it is placed again (as `worker-start --on` would place it) and followed there.
 */
async function followFleetRun(
  deps: FleetLauncherDeps,
  first: AutomationRunPlacement,
  runsOn: AutomationRunsOn,
  request: Omit<FleetRunRequest, 'attempt'>
): Promise<Completion & { ranOn: AutomationRunPlacement }> {
  let placement = first
  const lost: string[] = []
  for (;;) {
    const outcome = await deps.watch(placement)
    if (outcome.kind !== 'lost') {
      return { ...outcomeCompletion(placement, outcome), ranOn: placement }
    }
    lost.push(placement.host)
    const failure = automationRunFailure('fleetWorkerLost', { host: placement.host })
    if (placement.attempt > (runsOn.retries ?? 0)) {
      return { status: 'dispatch_failed', ...failure, ranOn: { ...placement, lostOn: lost } }
    }
    let next: FleetRunStarted
    try {
      next = await deps.start({ ...request, attempt: placement.attempt + 1 })
    } catch (error) {
      const reason = errorMessage(error)
      return {
        status: 'dispatch_failed',
        error: `${failure.error} ${reason}`,
        ranOn: { ...placement, lostOn: lost }
      }
    }
    if (next.here) {
      return { status: 'dispatch_failed', ...failure, ranOn: { ...placement, lostOn: lost } }
    }
    placement = { ...next.placement, lostOn: [...lost] }
  }
}

/**
 * Wraps a launcher so a run whose automation (or bot) chose a fleet host runs there while the
 * worker fleet is on. Without the fleet, or with "this computer", the run launches as before.
 */
export function withFleetPlacement<Target>(
  inner: AutomationMainLauncher<Target>,
  deps: FleetLauncherDeps,
  repoOf: (target: Target) => Pick<Repo, 'displayName'> | null,
  workspaceOf: (request: LaunchRequest<Target>) => string
): AutomationMainLauncher<Target> {
  const launch = async (request: LaunchRequest<Target>): Promise<AutomationLaunch> => {
    const bot = request.automation.bot ? deps.botOf(request.automation) : null
    const runsOn =
      isWorkerFleetOn(deps.runtime) && !botRunStaysHere(request, bot)
        ? effectiveRunsOn(request.automation, bot)
        : null
    // An automation pinned to an SSH target runs there, as its owner set it up.
    if (
      !runsOn ||
      request.automation.executionTargetType !== 'local' ||
      setupStaysHere(request.automation) ||
      launchStaysHere(request.automation)
    ) {
      return inner(request)
    }
    const repo = repoOf(request.target)
    if (!repo) {
      throw new AutomationDispatchRefusedError(automationRunFailure('fleetNeedsProject'))
    }
    const workspaceId = workspaceOf(request)
    const fleetRequest: Omit<FleetRunRequest, 'attempt'> = {
      automationId: request.automation.id,
      runId: request.run.id,
      title: request.run.title || request.automation.name,
      prompt: promptOf(request.automation),
      agent: request.automation.agentId,
      on: runsOn.on,
      // By name: the worker has its own repo ids and resolves this computer's repo by name.
      repo: repo.displayName,
      workspaceId
    }
    request.gate.check()
    let started: FleetRunStarted
    try {
      started = await deps.start({ ...fleetRequest, attempt: 1 })
    } catch (error) {
      if (error instanceof FleetRunNotPlacedError) {
        throw new AutomationDispatchRefusedError(notPlaced(error))
      }
      throw error
    }
    if (started.here) {
      return inner(request)
    }
    const launched: AutomationLaunch = {
      sessionKind: 'terminal',
      workspaceId,
      terminalSessionId: null,
      ranOn: started.placement,
      completion: followFleetRun(deps, started.placement, runsOn, fleetRequest)
    }
    request.gate.accept(launched)
    return launched
  }
  return Object.assign(launch, inner.prepare ? { prepare: inner.prepare } : {})
}

function notPlaced(error: Error): AutomationRunFailure {
  return automationRunFailure('fleetNotPlaced', { reason: error.message })
}
