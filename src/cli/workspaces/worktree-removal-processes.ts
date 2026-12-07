import { realpath } from 'node:fs/promises'
import { isLocalExecutionHost } from '../../shared/execution-host/execution-host'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  findCallerInRemovalTarget,
  type CallerInRemovalTarget,
  type CallerTerminalLookupClient
} from './worktree-removal-caller-in-target'

type WorkspaceProcessesRemoval = {
  checkWorkspaceProcesses: boolean
  stopWorkspaceProcesses?: 'all'
}

/** The caller's own terminal or session in the target, and the process check that depends on it. */
export async function readRemovalCallerAndProcesses(
  flags: Map<string, string | boolean>,
  cwd: string,
  target: {
    client: CallerTerminalLookupClient
    worktree: Parameters<typeof findCallerInRemovalTarget>[1] & { path: string }
  }
): Promise<{ caller?: CallerInRemovalTarget; workspaceProcesses: WorkspaceProcessesRemoval }> {
  const caller = await findCallerInRemovalTarget(target.client, target.worktree)
  const workspaceProcesses = await readWorkspaceProcessesRemoval(flags, cwd, {
    ...target,
    callerInTarget: caller !== undefined
  })
  return { caller, workspaceProcesses }
}

/** The host checks for processes outside Orca's terminals unless the caller opts out with --ignore-processes. */
async function readWorkspaceProcessesRemoval(
  flags: Map<string, string | boolean>,
  cwd: string,
  target: {
    worktree: { path: string; hostId?: string | null }
    client: { isRemote: boolean }
    callerInTarget: boolean
  }
): Promise<WorkspaceProcessesRemoval> {
  const checkWorkspaceProcesses = flags.get('ignore-processes') !== true
  const stopsProcesses = flags.get('stop-processes') === true
  if (stopsProcesses && !checkWorkspaceProcesses) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--stop-processes and --ignore-processes cannot be combined. Pass one of them.'
    )
  }
  // This shell and the CLI itself would be listed, and --stop-processes would stop them. A
  // workspace on another host only shares the spelling of the path, so cwd cannot be inside it.
  // A caller in the target's own terminal or session is Orca's, so it is never listed.
  const { worktree, client, callerInTarget } = target
  if (
    checkWorkspaceProcesses &&
    !callerInTarget &&
    !client.isRemote &&
    isLocalExecutionHost(worktree.hostId)
  ) {
    const [realWorktreePath, realCwd] = await Promise.all(
      [worktree.path, cwd].map((path) => realpath(path).catch(() => path))
    )
    if (isPathInsideOrEqual(worktree.path, cwd) || isPathInsideOrEqual(realWorktreePath, realCwd)) {
      throw new RuntimeClientError(
        'invalid_argument',
        'The current directory is inside this workspace. Run the command from outside it, or pass --ignore-processes.'
      )
    }
  }
  return stopsProcesses
    ? { checkWorkspaceProcesses, stopWorkspaceProcesses: 'all' }
    : { checkWorkspaceProcesses }
}
