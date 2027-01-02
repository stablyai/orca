import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import { agentHookHostSettings } from '../../../../agent-hooks/installation/agent-hook-host-settings'
import {
  isAgentStatusHooksEnabled,
  isAgentStatusHooksEnabledForAgent
} from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { getManagedAgentHookStatuses } from '../../../../agent-hooks/installation/managed-agent-hook-controls'
import { mergeManagedAgentHookReport } from '../../../../agent-hooks/installation/managed-agent-hook-status-report'
import { expandHomePrefix } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { isClaudeSideloadingRefused } from '../../../../claude/configuration/claude-sideload-policy'
import { prepareManagedWslCodexHomeBeforeShellLaunch } from '../../../../codex/hooks/installation/managed-wsl-home-shell-preflight'
import { getManagedHostAgentHookStatusReader } from '../../../hosts/management/managed-host-agent-hook-status-registry'
import { defineMethod } from '../../core'
import { PrepareCodexForWslPaneParams } from '#shared/rpc-contract/accounts/agent-hooks-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const AGENT_HOOK_METHODS = [
  defineMethod({
    name: 'agentHooks.prepareCodexForWslPane',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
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
          agentHookHostSettings(runtime.parts.host.requireStore().getSettings(), true),
          'codex'
        )
      })
    }
  }),
  defineMethod({
    name: 'agentHooks.getClaudeSideloadPolicy',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (
      _params,
      { runtime }
    ): Promise<RpcResultByMethod['agentHooks.getClaudeSideloadPolicy']> => {
      const configDir = expandHomePrefix(
        runtime.parts.host.requireStore().getSettings().agentDefaultEnv?.claude
          ?.CLAUDE_CONFIG_DIR ?? ''
      )
      const blocked = await isClaudeSideloadingRefused({ configDir })
      return { blocked }
    }
  }),
  defineMethod({
    name: 'agentHooks.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (
      _params,
      { runtime, clientKind }
    ): Promise<RpcResultByMethod['agentHooks.status']> => {
      const settings = runtime.parts.host.requireStore().getSettings()
      // Only local callers aggregate this desktop's managed SSH hosts; remote callers inspect this host alone.
      const [liveStatuses, managedHosts] = await Promise.all([
        getManagedAgentHookStatuses(),
        clientKind === undefined
          ? (getManagedHostAgentHookStatusReader()?.().catch(() => []) ?? Promise.resolve([]))
          : Promise.resolve([])
      ])
      return {
        enabled: isAgentStatusHooksEnabled(settings),
        statuses: mergeManagedAgentHookReport(liveStatuses, settings),
        ...(managedHosts.length > 0
          ? ({ managedHosts } satisfies AddedReplyField<
              RpcResultByMethod['agentHooks.status'],
              'managedHosts'
            >)
          : {})
      }
    }
  })
]
