import { getSetupRunnerCommandPlatformForPath } from '#shared/agent-launch/startup/setup-runner-command'
import { WorktreeStartTerminals } from '#shared/rpc-contract/workspaces/worktree-params'
import { terminalImageViewerSupported } from '../../../terminal/launch/terminal-image-viewer-env'
import { defineMethod, notShared } from '../../core'

export const WORKTREE_START_TERMINALS_METHOD = defineMethod({
  name: 'worktree.startTerminals',
  ...notShared('workspace'),
  callers: {
    phone: 'refused',
    teammate: { class: 'scoped', hostWindow: 'none', homeTabs: 'hostList' }
  },
  params: WorktreeStartTerminals,
  handler: async (params, context) => {
    const { setup, defaultTabs, agentFollows } = params
    const { runtime } = context
    const worktree = await runtime.showManagedWorktree(params.worktree)
    if (params.worktreeInstanceId && worktree.instanceId !== params.worktreeInstanceId) {
      throw new Error('Another workspace replaced the one that was created.')
    }
    const { setupSpawned, failed } = await runtime.provisionManagedWorktreeTerminals({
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
    return { started: true as const, ...(failed ? { tabsFailed: true as const } : {}) }
  }
})
