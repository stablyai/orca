// Runs an automation's opt-in artifact check in its resolved run target after the agent turn,
// before the result may be delivered. Same command/timeout/result shape as the precheck gate.
import type { Automation } from '../../../shared/automations/automation-definition'
import type {
  AutomationDispatchResult,
  AutomationPrecheckResult
} from '../../../shared/automations/history/automation-run'
import { isFinalAutomationRunStatus } from '../../../shared/automations/history/automation-run'
import {
  didAutomationPrecheckPass,
  formatAutomationArtifactCheckFailure
} from '../../../shared/automations/launch/automation-precheck'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { Store } from '../../persistence/loading-store/store'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'
import { botAutomationPrecheckEnv, type BotPrecheckHomeOf } from './bot-automation-precheck-env'
import { failedPrecheckResult, runAutomationPrecheck } from './precheck-runner'

/** Null when the automation configured no check or the run is gone; a target that cannot be
 *  resolved records a failed check rather than skipping verification silently. */
export async function runAutomationArtifactCheck(
  store: Pick<Store, 'listAutomations' | 'listAutomationRuns'>,
  automationId: string,
  runId: string,
  resolveTarget: (automation: Automation) => AutomationRunTargetResult,
  botPrecheckHomeOf?: BotPrecheckHomeOf
): Promise<AutomationPrecheckResult | null> {
  const automation = store.listAutomations().find((entry) => entry.id === automationId)
  const artifactCheck = automation?.artifactCheck
  if (!automation || !artifactCheck) {
    return null
  }
  const run = store.listAutomationRuns(automationId).find((entry) => entry.id === runId)
  if (!run) {
    return null
  }
  const target = resolveTarget(automation)
  if (!target.ok) {
    return failedPrecheckResult(artifactCheck, Date.now(), target.error)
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
    precheck: artifactCheck,
    target:
      automation.executionTargetType === 'ssh'
        ? { type: 'ssh', cwd: target.cwd, connectionId: automation.executionTargetId }
        : { type: 'local', cwd: localCwd },
    ...(botEnv && automation.executionTargetType !== 'ssh' ? { env: botEnv } : {})
  })
}

/** Applies the opt-in artifact check to a completed dispatch result before it commits, so a
 *  missing business artifact fails the run at the verify stage instead of passing as delivered.
 *  Bot runs check inside their delivery path (before posting); surfaces without delivery are
 *  covered here. Completions already carrying a check result are left alone. */
export async function applyAutomationArtifactCheck(
  store: Pick<Store, 'listAutomations' | 'listAutomationRuns'>,
  resolveTarget: (automation: Automation) => AutomationRunTargetResult,
  result: AutomationDispatchResult,
  botPrecheckHomeOf?: BotPrecheckHomeOf
): Promise<AutomationDispatchResult> {
  if (result.status !== 'completed' || result.artifactCheckResult !== undefined) {
    return result
  }
  const current = store.listAutomationRuns().find((entry) => entry.id === result.runId)
  if (!current || isFinalAutomationRunStatus(current.status)) {
    return result
  }
  const check = await runAutomationArtifactCheck(
    store,
    current.automationId,
    current.id,
    resolveTarget,
    botPrecheckHomeOf
  )
  if (!check) {
    return result
  }
  if (didAutomationPrecheckPass(check)) {
    return { ...result, artifactCheckResult: check }
  }
  return {
    ...result,
    status: 'dispatch_failed',
    artifactCheckResult: check,
    error: formatAutomationArtifactCheckFailure(check),
    outputSnapshot: result.outputSnapshot ?? null
  }
}
