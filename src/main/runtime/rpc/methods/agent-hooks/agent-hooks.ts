import { isAgentStatusHooksEnabledForAgent } from '../../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isClaudeSideloadingRefused } from '../../../../claude/configuration/claude-sideload-policy'
import { prepareManagedWslCodexHomeBeforeShellLaunch } from '../../../../codex/hooks/installation/managed-wsl-home-shell-preflight'
import { defineMethod } from '../../core'
import { PrepareCodexForWslPaneParams } from '../../../../../shared/rpc-contract/accounts/agent-hooks-params'

export const AGENT_HOOK_METHODS = [
  defineMethod({
    name: 'agentHooks.prepareCodexForWslPane',
    permission: 'workspace',
    share: 'not-shared',
    params: PrepareCodexForWslPaneParams,
    handler: async (params, { runtime, clientKind }) => {
      if (clientKind !== undefined) {
        throw new Error('Codex hook preparation is only available to the local Orca CLI.')
      }
      return await prepareManagedWslCodexHomeBeforeShellLaunch({
        env: {
          CODEX_HOME: params.codexHome,
          ORCA_CODEX_HOME: params.orcaCodexHome,
          WSL_DISTRO_NAME: params.wslDistro
        },
        hooksEnabled: isAgentStatusHooksEnabledForAgent(
          runtime.requireStore().getSettings(),
          'codex'
        )
      })
    }
  }),
  defineMethod({
    name: 'agentHooks.getClaudeSideloadPolicy',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => {
      const configDir = runtime.requireStore().getSettings().agentDefaultEnv
        ?.claude?.CLAUDE_CONFIG_DIR
      const blocked = await isClaudeSideloadingRefused({ configDir })
      return { blocked }
    }
  })
]
