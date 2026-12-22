import type { Automation } from '../../../shared/automations/automation-definition'
import type {
  AutomationDispatchResult,
  AutomationRun
} from '../../../shared/automations/history/automation-run'
import { assertAutomationCommand } from '../../../shared/automations/launch/automation-command'
import { didAutomationPrecheckPass } from '../../../shared/automations/launch/automation-precheck'
import { runAutomationPrecheck } from './precheck-runner'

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
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
