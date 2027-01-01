// Skip coalescing requires a fixed, byte-identical sentence for each refusal reason.
import { wslSetVersion2Command } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { Store } from '../../persistence/loading-store/store'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import {
  resolveAutomationRunTarget,
  type AutomationRunTargetResult
} from '../ownership/run-target-resolution'
import type { AutomationRunWriter } from '../run-history/run-writer'
import { wslMoveRepoBackoff } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import { pastAutomationEnd } from '#shared/automations/automation-end'
import { isOrcadFencedAutomation } from '../ownership/orcad-fenced-automation'
import type { AutomationRunEvent } from '#shared/automation-event-triggers'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { wslBridgeOfflineSubjectOfPath } from '../../wsl/host-lifecycle/wsl-bridge-offline'
import { automationRunPlaces, runsOnThisComputer } from './automation-run-place'
import {
  automationRunFailure,
  type AutomationRunFailure
} from '#shared/automations/history/automation-run-failure-copy'

const MISSED_RUN = automationRunFailure('missedGraceWindow')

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
async function describeStoppedWslDistroRefusal(
  store: Store,
  automation: Automation,
  target: Extract<AutomationRunTargetResult, { ok: true }>
): Promise<AutomationRunFailure | null> {
  for (const { path, wslDistro } of automationRunPlaces(store, automation, target)) {
    const blocked = await blockedWslDistroForPath(path, wslDistro)
    if (blocked) {
      return blocked.state === 'offline'
        ? wslBridgeOfflineFailure(blocked)
        : automationRunFailure('wslDistroStopped', { distro: blocked.distro })
    }
  }
  return null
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

/** Run now and events may start a stopped distro, but nothing opens an offline bridge project. */
function describeOfflineWslRefusal(
  target: Extract<AutomationRunTargetResult, { ok: true }>
): AutomationRunFailure | null {
  const offline = runsOnThisComputer(target) ? wslBridgeOfflineSubjectOfPath(target.cwd) : null
  return offline ? wslBridgeOfflineFailure(offline) : null
}

/** Only a scheduled run waits for a stopped distro: it comes round again, but a skipped event is lost. */
export async function describeWslRefusal(
  store: Store,
  automation: Automation,
  trigger: AutomationRun['trigger'],
  target: Extract<AutomationRunTargetResult, { ok: true }>
): Promise<AutomationRunFailure | null> {
  return trigger === 'scheduled'
    ? await describeStoppedWslDistroRefusal(store, automation, target)
    : describeOfflineWslRefusal(target)
}

/** Before a run is created: the synchronous reasons, then its distro (an async read). */
export async function describeAdmissionRefusal(
  store: Store,
  automation: Automation,
  trigger: AutomationRun['trigger'],
  input: Parameters<typeof describeScheduledRefusal>[0]
): Promise<AutomationRunFailure | null> {
  return (
    describeScheduledRefusal(input) ??
    (input.target.ok ? await describeWslRefusal(store, automation, trigger, input.target) : null)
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

export const SCHEDULER_TICK_MS = 60 * 1000

/** How late past grace a run may start: one tick to reach it and one for jitter. */
const LATE_START_TOLERANCE_MS = 2 * SCHEDULER_TICK_MS

/** Whether a run starting now is past grace plus tolerance; the wake gate's own wait never counts.
 *  Once its automation's end has passed only the tolerance is left. */
export function missedBeyondGrace(input: {
  automation: Automation
  scheduledFor: number
  now: number
  wakeGateDelayMs: number
  /** A scheduled run's spread after its occurrence, which is not lateness. */
  spreadMs?: number
}): boolean {
  const graceMs = pastAutomationEnd(input.automation, input.now)
    ? 0
    : input.automation.missedRunGraceMinutes * 60 * 1000
  const lateMs = input.now - input.wakeGateDelayMs - input.scheduledFor - (input.spreadMs ?? 0)
  return lateMs > graceMs + LATE_START_TOLERANCE_MS
}

/** A missed event folds into the previous missed row, so events missed while Orca was off read as one. */
export async function recordMissedRun(input: {
  runs: AutomationRunWriter
  automation: Automation
  scheduledFor: number
  event?: AutomationRunEvent
  failure?: AutomationRunFailure
}): Promise<AutomationRun> {
  const { runs, automation, scheduledFor, event, failure = MISSED_RUN } = input
  const repeated = event
    ? await runs.repeatSkip(automation.id, failure.error, scheduledFor, event)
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
    ...failure
  })
}
