// Skip coalescing requires a fixed, byte-identical sentence for each refusal reason.
import { wslSetVersion2Command } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { Store } from '../../persistence/loading-store/store'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import {
  resolveAutomationRunTarget,
  type AutomationRunTargetResult
} from '../ownership/run-target-resolution'
import type { AutomationRunWriter } from '../run-history/run-writer'
import { wslMoveRepoBackoff } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { isOrcadFencedAutomation } from '../ownership/orcad-fenced-automation'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { wslBridgeOfflineSubjectOfPath } from '../../wsl/host-lifecycle/wsl-bridge-offline'
import { getLocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import {
  AUTOMATION_RUN_FAILURE_COPY,
  automationRunFailure,
  type AutomationRunFailure
} from '../../../shared/automations/history/automation-run-failure-copy'

export const MISSED_RUN = AUTOMATION_RUN_FAILURE_COPY.missedGraceWindow

function targetFailure({
  ok: _ok,
  ...failure
}: Extract<AutomationRunTargetResult, { ok: false }>): AutomationRunFailure {
  return failure
}

/** Bot runs launch in main; other runs need a window or the headless dispatcher. */
export function canDispatchTo(
  launchers: { repo: boolean; bot: boolean },
  target: AutomationRunTargetResult
): boolean {
  return target.ok && 'bot' in target ? launchers.bot : launchers.repo
}

/** Decide refusals before creating rows so repeated skips can coalesce. */
export function describeScheduledRefusal(input: {
  target: AutomationRunTargetResult
  canDispatch: boolean
}): AutomationRunFailure | null {
  if (!input.target.ok) {
    return targetFailure(input.target)
  }
  const backoff = 'repo' in input.target ? wslMoveRepoBackoff(input.target.repo) : null
  if (backoff) {
    return automationRunFailure(backoff === 'moving' ? 'wslMoveInProgress' : 'wslMoveOwnedByHost')
  }
  return input.canDispatch ? null : automationRunFailure('noDispatchHost')
}

/**
 * A scheduled run never starts a stopped (or unverifiable) WSL distro; Run now is the user's
 * act. A host-path project whose Git runs in WSL names its distro through the project runtime.
 */
export async function describeStoppedWslDistroRefusal(
  store: Store,
  target: Extract<AutomationRunTargetResult, { ok: true }>
): Promise<AutomationRunFailure | null> {
  if (!runsOnThisComputer(target)) {
    return null
  }
  let wslDistro: string | undefined
  try {
    // A bot target has no project runtime; its folder path alone names a UNC distro.
    wslDistro =
      'repo' in target ? getLocalProjectWorktreeGitOptions(store, target.repo).wslDistro : undefined
  } catch {
    // A runtime needing repair fails its own dispatch; the path alone still names a UNC distro.
  }
  const blocked = await blockedWslDistroForPath(target.cwd, wslDistro)
  if (blocked?.state === 'offline') {
    return wslBridgeOfflineFailure(blocked)
  }
  return blocked ? automationRunFailure('wslDistroStopped', { distro: blocked.distro }) : null
}

/** No start lifts an offline bridge project, so the copy names Move or Remove. */
function wslBridgeOfflineFailure(at: {
  distro: string
  drive?: boolean
  driveProject?: boolean
}): AutomationRunFailure {
  const { distro, drive, driveProject } = at
  if (drive) {
    return automationRunFailure('wslBridgeOfflineDrive', { distro })
  }
  return driveProject
    ? automationRunFailure('wslBridgeOfflineDriveWorkspace', { distro })
    : automationRunFailure('wslBridgeOffline', { distro, command: wslSetVersion2Command(distro) })
}

/** A Windows SSH host can have the same share path as a project of this computer. */
function runsOnThisComputer(target: Extract<AutomationRunTargetResult, { ok: true }>): boolean {
  return !('repo' in target) || getRepoExecutionHostId(target.repo) === LOCAL_EXECUTION_HOST_ID
}

/** Run now may start a stopped distro, but nothing opens an offline bridge project. */
export function describeOfflineWslRefusal(
  target: Extract<AutomationRunTargetResult, { ok: true }>
): AutomationRunFailure | null {
  const offline = runsOnThisComputer(target) ? wslBridgeOfflineSubjectOfPath(target.cwd) : null
  return offline ? wslBridgeOfflineFailure(offline) : null
}

/** A tick's refusal: the synchronous reasons, then a stopped WSL distro (an async read). */
export async function describeScheduledTickRefusal(
  store: Store,
  input: Parameters<typeof describeScheduledRefusal>[0] & { command?: Automation['command'] }
): Promise<AutomationRunFailure | null> {
  // Commands run in main, so they need no launcher.
  const canDispatch = input.canDispatch || Boolean(input.command)
  return (
    describeScheduledRefusal({ target: input.target, canDispatch }) ??
    (input.target.ok ? await describeStoppedWslDistroRefusal(store, input.target) : null)
  )
}

/** Record refused manual attempts so run history agrees with the caller’s typed conflict. */
export async function recordRefusedAutomationRun(input: {
  store: Store
  runs: AutomationRunWriter
  automation: Automation
  allowRemoteHostScheduling: boolean
}): Promise<void> {
  if (isOrcadFencedAutomation(input.store, input.automation)) {
    return
  }
  const target = resolveAutomationRunTarget(input.store, input.automation, {
    allowRemoteHostScheduling: input.allowRemoteHostScheduling
  })
  const run = await input.runs.createRun(input.automation, Date.now(), 'manual')
  const failure = target.ok ? automationRunFailure('noRunnableHost') : targetFailure(target)
  await input.runs.updateRun({
    runId: run.id,
    status: 'skipped_unavailable',
    workspaceId: input.automation.workspaceId,
    ...failure
  })
}

/** Fold broken schedules into one retained skip without interrupting the scheduler tick. */
export async function recordUnevaluableAutomation(input: {
  runs: AutomationRunWriter
  automation: Automation
  scheduledFor: number
  error: unknown
}): Promise<void> {
  const { automation, scheduledFor } = input
  const failure = automationRunFailure('unevaluableSchedule')
  try {
    // Keep nextRunAt for automatic retry after repair; fold repeated failures to avoid row churn.
    if (await input.runs.repeatSkip(automation.id, failure.error, scheduledFor)) {
      return
    }
    console.error('[automations] failed to evaluate automation:', automation.id, input.error)
    const run = await input.runs.createRun(automation, scheduledFor)
    if (run.status !== 'pending') {
      return
    }
    await input.runs.updateRun({
      runId: run.id,
      status: 'skipped_unavailable',
      workspaceId: automation.workspaceId,
      ...failure
    })
  } catch (writeError) {
    console.error(
      '[automations] failed to record unevaluable automation:',
      automation.id,
      input.error,
      writeError
    )
  }
}

/** How late past grace a run may start: one 60 s tick to reach it and one for jitter. */
const LATE_START_TOLERANCE_MS = 2 * 60 * 1000

/** Whether a run starting now is past grace plus tolerance; the wake gate's own wait never counts. */
export function missedBeyondGrace(input: {
  automation: Automation
  scheduledFor: number
  now: number
  wakeGateDelayMs: number
  /** A scheduled run's spread after its occurrence, which is not lateness. */
  spreadMs?: number
}): boolean {
  const graceMs = input.automation.missedRunGraceMinutes * 60 * 1000
  const lateMs = input.now - input.wakeGateDelayMs - input.scheduledFor - (input.spreadMs ?? 0)
  return lateMs > graceMs + LATE_START_TOLERANCE_MS
}

/** A missed event folds into the previous missed row, so events missed while Orca was off read as one. */
export async function recordMissedRun(input: {
  runs: AutomationRunWriter
  automation: Automation
  scheduledFor: number
  event?: AutomationRunEvent
}): Promise<AutomationRun> {
  const { runs, automation, scheduledFor, event } = input
  const repeated = event
    ? await runs.repeatSkip(automation.id, MISSED_RUN, scheduledFor, event)
    : null
  if (repeated) {
    return repeated
  }
  const missed = await runs.createRun(
    automation,
    scheduledFor,
    event ? 'event' : 'scheduled',
    event
  )
  if (missed.status !== 'pending') {
    return missed
  }
  return runs.updateRun({
    runId: missed.id,
    status: 'skipped_missed',
    workspaceId: automation.workspaceId,
    ...automationRunFailure('missedGraceWindow')
  })
}
