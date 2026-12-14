import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { getRequiredWorktreeSelector } from '../workspace-selection/workspace-selector'
import type { WorkspaceSleepOutcome } from '../../shared/workspace/lifecycle/workspace-sleep'

type WorktreeSleepResult = { worktreeId: string } & Partial<WorkspaceSleepOutcome>

function formatWorktreeSleep({ worktreeId, chatFailed, vmSuspendFailure }: WorktreeSleepResult) {
  const lines = [`Put ${worktreeId} to sleep.`]
  if (chatFailed) {
    lines.push('Warning: could not confirm that every chat stopped.')
  }
  if (vmSuspendFailure) {
    lines.push(`Warning: its VM is still running: ${vmSuspendFailure}`)
  }
  return lines.join('\n')
}

export const WORKTREE_SLEEP_HANDLERS: Record<string, CommandHandler> = {
  'worktree sleep': async ({ flags, client, cwd, json }) => {
    const worktree = await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    const result = await client.call<WorktreeSleepResult>('worktree.sleep', { worktree })
    printResult(result, json, formatWorktreeSleep)
  }
}
