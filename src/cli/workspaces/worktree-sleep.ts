import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { getRequiredWorktreeSelector } from '../workspace-selection/workspace-selector'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { WorkspaceSleepOutcome } from '../../shared/workspace/lifecycle/workspace-sleep'
import { findCallerInRemovalTarget } from './worktree-removal-caller-in-target'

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

// Sleep stops the caller's own terminal or chat before the host replies, so the result would be lost.
async function refuseCallerInTarget(client: RuntimeClient, worktree: string): Promise<void> {
  // The caller check only sees this machine's own terminals and sessions.
  if (client.isRemote) {
    return
  }
  const shown = await client.call<{ worktree: { id: string; hostId?: ExecutionHostId } }>(
    'worktree.show',
    { worktree, matchFolderWorkspaces: true }
  )
  const target = shown.result.worktree
  const caller = await findCallerInRemovalTarget(client, target)
  if (!caller) {
    return
  }
  const what =
    caller.kind === 'terminal'
      ? `the terminal running it (${caller.handle})`
      : `the agent session running it (${caller.address})`
  throw new RuntimeClientError(
    'caller_in_target_workspace',
    `orca worktree sleep would stop ${what} before it could report anything: it belongs to ${target.id}. Nothing was put to sleep.`,
    {
      ...(caller.kind === 'terminal'
        ? { callerTerminal: caller.handle }
        : { callerSession: caller.address }),
      nextSteps: ['Run the same command from another workspace or a plain shell.']
    }
  )
}

export const WORKTREE_SLEEP_HANDLERS: Record<string, CommandHandler> = {
  'worktree sleep': async ({ flags, client, cwd, json }) => {
    const worktree = await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    await refuseCallerInTarget(client, worktree)
    const result = await client.call<WorktreeSleepResult>('worktree.sleep', { worktree })
    printResult(result, json, formatWorktreeSleep)
  }
}
