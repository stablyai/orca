import { getSetupRunnerCommandPlatformForPath } from '../../../../../shared/agent-launch/startup/setup-runner-command'
import { WorktreeStartTerminals } from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { terminalImageViewerSupported } from '../../../terminal/launch/terminal-image-viewer-env'
import { defineMethod, notShared } from '../../core'

export const WORKTREE_START_TERMINALS_METHOD = defineMethod({
  name: 'worktree.startTerminals',
  ...notShared('workspace'),
  params: WorktreeStartTerminals,
  handler: async ({ worktree: selector, setup, defaultTabs, agentFollows }, context) => {
    const { runtime } = context
    const worktree = await runtime.showManagedWorktree(selector)
    const { setupSpawned } = await runtime.provisionManagedWorktreeTerminals({
      worktreeSelector: `id:${worktree.id}`,
      worktreeId: worktree.id,
      worktreePath: worktree.path,
      ...(setup ? { setup } : {}),
      ...(setup?.command ? { wrappedSetup: { command: setup.command } } : {}),
      ...(defaultTabs ? { defaultTabs } : {}),
      hasStartupTerminal: false,
      callerProvidesSurface: agentFollows === true,
      setupCommandPlatform: getSetupRunnerCommandPlatformForPath(
        setup?.runnerScriptPath ?? '',
        process.platform === 'win32' ? 'windows' : 'posix'
      ),
      surfaceOwner: false,
      terminalImageViewerSupported: terminalImageViewerSupported(context),
      wslUserAct: true
    })
    if (setup && !setupSpawned) {
      throw new Error('Could not start setup in this workspace.')
    }
    return { started: true as const }
  }
})
