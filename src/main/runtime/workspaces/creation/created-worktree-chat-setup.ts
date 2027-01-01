import { getSetupRunnerCommandPlatformForPath } from '#shared/agent-launch/startup/setup-runner-command'
import type { RunSetupBeforeChatArgs } from '#shared/worktree/create-types'
import { waitForSetupTerminal } from '../../rpc/methods/agent-launch/agent-launch-worktree-creation'
import type { WorkspaceCreationsPart } from './workspace-creations-part'

/** Settles once Setup ends, its tab closes or the wait gives up. `started: false` leaves Setup to the window. */
export async function runCreatedWorktreeSetupBeforeChat(
  workspaceCreation: Pick<
    WorkspaceCreationsPart,
    'provisionManagedWorktreeTerminals' | 'waitForSetupTerminalCompletion'
  >,
  { worktreeId, worktreePath, setup, defaultTabs }: RunSetupBeforeChatArgs
): Promise<{ started: boolean }> {
  const { setupSpawned, setupTerminalHandle } =
    await workspaceCreation.provisionManagedWorktreeTerminals({
      worktreeSelector: `id:${worktreeId}`,
      worktreeId,
      worktreePath,
      setup,
      ...(defaultTabs ? { defaultTabs } : {}),
      hasStartupTerminal: false,
      callerProvidesSurface: true,
      setupCommandPlatform: getSetupRunnerCommandPlatformForPath(
        setup.runnerScriptPath,
        process.platform === 'win32' ? 'windows' : 'posix'
      ),
      observeSetupCompletion: true,
      surfaceOwner: false,
      wslUserAct: true
    })
  if (setupTerminalHandle) {
    await waitForSetupTerminal(workspaceCreation, setupTerminalHandle)
  }
  return { started: setupSpawned }
}
