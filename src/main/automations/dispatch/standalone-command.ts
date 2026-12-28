import type { Automation } from '../../../shared/automations/automation-definition'
import type {
  AutomationDispatchResult,
  AutomationRun
} from '../../../shared/automations/history/automation-run'
import { errorMessage } from '../../../shared/errors/error-message'
import { assertAutomationCommand } from '../../../shared/automations/launch/automation-command'
import { didAutomationPrecheckPass } from '../../../shared/automations/launch/automation-precheck'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'
import { AutomationDispatchCancelledError } from './automation-dispatch-cancelled-error'
import { runAutomationPrecheck } from './precheck-runner'

/** Rechecks right before the process starts, because preparing a command is async and a removal,
 * edit or move may have landed since the claim. */
export async function admitStandaloneCommand(checks: {
  requireLiveWorkspace(): Promise<void>
  readRun(): Pick<AutomationRun, 'status'>
  resolveCurrentTarget(): AutomationRunTargetResult
}): Promise<void> {
  await checks.requireLiveWorkspace()
  if (checks.readRun().status !== 'dispatching') {
    throw new AutomationDispatchCancelledError('The run changed before its command could start.')
  }
  const latest = checks.resolveCurrentTarget()
  if (!latest.ok) {
    throw new AutomationDispatchCancelledError(latest.error)
  }
}

/** Called only after the durable claim and target recheck. A command is the entire run,
 * including on Run now. Never retry a failed command as an agent launch. */
export async function runStandaloneCommand(
  automation: Automation,
  run: Pick<AutomationRun, 'id' | 'trigger'>,
  cwd: string,
  admit?: () => void | Promise<void>
): Promise<AutomationDispatchResult> {
  const base = { runId: run.id, workspaceId: automation.workspaceId }
  try {
    assertAutomationCommand(automation)
    const command = automation.command
    if (!command || run.trigger === 'event') {
      throw new Error('A standalone command requires a scheduled or manual run.')
    }
    // cmd.exe silently substitutes a different working directory for UNC paths,
    // including WSL checkouts. This execution path only supports local folders.
    if (process.platform === 'win32' && /^[\\/]{2}/.test(cwd)) {
      throw new Error('A standalone command cannot run in a Windows network or WSL folder.')
    }
    const result = await runAutomationPrecheck({
      precheck: command,
      target: { type: 'local', cwd, admit }
    })
    const ok = didAutomationPrecheckPass(result)
    const error = result.timedOut
      ? 'Command timed out.'
      : (result.error ?? `Command exited with code ${result.exitCode ?? 'unknown'}.`)
    return {
      ...base,
      status: ok ? 'completed' : 'dispatch_failed',
      error: ok ? null : error,
      precheckResult: result,
      outputSnapshot: {
        format: 'plain_text',
        content: [result.stdout, result.stderr].filter(Boolean).join('\n'),
        capturedAt: result.completedAt,
        truncated: result.stdoutTruncated || result.stderrTruncated
      }
    }
  } catch (error) {
    return {
      ...base,
      status: 'dispatch_failed',
      error: errorMessage(error)
    }
  }
}
