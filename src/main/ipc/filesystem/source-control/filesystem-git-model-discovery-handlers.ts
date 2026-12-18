import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { CommitMessageAgentRuntimeTarget } from '../../../text-generation/execution/commit-message-agent-environment'
import { discoverCommitMessageModelsLocal } from '../../../text-generation/commit-message-text-generation'
import type { DiscoverCommitMessageModelsResult } from '../../../text-generation/source-control-text-generation-types'
import { prepareLocalCommitMessageAgentEnv } from '../../../text-generation/execution/commit-message-agent-environment'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  resolveModelDiscoveryLocalPath,
  getLocalAgentRuntimeTarget
} from './filesystem-source-control-ai-targets'
import { getLocalGitOptionsForRegisteredWorktree } from '../../worktrees/local-worktree-runtime-options'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'

export function registerFilesystemGitModelDiscoveryHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const { store, commitMessageAgentEnv } = context
  ipc.handle(
    'git:discoverCommitMessageModels',
    async (
      _event,
      args: { agentId: string; worktreePath?: string; connectionId?: string }
    ): Promise<DiscoverCommitMessageModelsResult> => {
      const agentId = args.agentId
      const agentCommandOverride = store.getSettings().agentCmdOverrides?.[agentId as TuiAgent]
      if (args.connectionId) {
        if (!args.worktreePath) {
          return { success: false, error: 'Missing worktree path for remote model discovery.' }
        }
        return {
          success: false,
          error: `No git provider for connection "${args.connectionId}"`
        }
      }
      let localRuntimeTarget: CommitMessageAgentRuntimeTarget = { runtime: 'host' }
      let localDiscoveryOptions: Parameters<typeof discoverCommitMessageModelsLocal>[3]
      if (args.worktreePath) {
        // Resolving realpaths a UNC root, which boots a stopped distro on its own (E9).
        const refused = await wslStoppedModelDiscovery(store, args.worktreePath)
        if (refused) {
          return refused
        }
        const worktreePath = await resolveModelDiscoveryLocalPath(store, args.worktreePath)
        const gitOptions = getLocalGitOptionsForRegisteredWorktree(
          store,
          args.worktreePath,
          worktreePath
        )
        const wslDistro = gitOptions.wslDistro ?? parseWslPath(args.worktreePath)?.distro
        localRuntimeTarget = wslDistro
          ? { runtime: 'wsl', wslDistro }
          : getLocalAgentRuntimeTarget(gitOptions)
        localDiscoveryOptions = wslDistro ? { cwd: worktreePath, wslDistro } : { cwd: worktreePath }
      }
      const localEnv = await prepareLocalCommitMessageAgentEnv(
        agentId,
        commitMessageAgentEnv,
        localRuntimeTarget
      )
      if (!localEnv.ok) {
        return { success: false, error: localEnv.error }
      }
      if (agentId === 'doubao') {
        localDiscoveryOptions = {
          ...localDiscoveryOptions,
          agentEnv: {
            ...store.getSettings().agentDefaultEnv?.doubao,
            DOUBAO_CLI_NO_UPDATE_CHECK: '1'
          }
        }
      }
      return localDiscoveryOptions
        ? discoverCommitMessageModelsLocal(
            agentId as TuiAgent,
            localEnv.env,
            agentCommandOverride,
            localDiscoveryOptions
          )
        : discoverCommitMessageModelsLocal(agentId as TuiAgent, localEnv.env, agentCommandOverride)
    }
  )
}

/** A picker listing models is not a start: refuse before anything touches a stopped distro. */
async function wslStoppedModelDiscovery(
  store: FilesystemHandlerContext['store'],
  worktreePath: string
): Promise<DiscoverCommitMessageModelsResult | null> {
  try {
    await assertWslUncPathRunning(
      worktreePath,
      getLocalGitOptionsForRegisteredWorktree(store, worktreePath, worktreePath).wslDistro
    )
    return null
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
}
