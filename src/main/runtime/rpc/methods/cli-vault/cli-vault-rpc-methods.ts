import { defineMethod, type RpcContext } from '../../core'
import { browserPasswordAgentBotOf } from '../../../../browser-passwords/browser-password-agent-bot'
import { getActiveRpcAgentSessionId, getActiveRpcCaller } from '../../callers/active-call'
import {
  CLI_VAULT_UNAVAILABLE_DETAIL,
  loadCliVaultAgentHost,
  type CliVaultHostCaller
} from '../../../../cli-vault/cli-vault-agent-host'
import { probeAgentSecretSandbox } from '../../../../../shared/agent-secrets/agent-secret-sandbox'
import {
  CliVaultList,
  CliVaultRun,
  CliVaultShieldStatus,
  ProjectSecretsList,
  ProjectSecretsRun
} from '../../../../../shared/rpc-contract/cli-vault/cli-vault-params'

function callerOf(
  botToken: string | undefined,
  { runtime, pairedDeviceId }: RpcContext
): CliVaultHostCaller {
  return {
    rpc: getActiveRpcCaller(),
    agentSessionId: getActiveRpcAgentSessionId(),
    bot: browserPasswordAgentBotOf(runtime, botToken, pairedDeviceId),
    pairedDeviceId
  }
}

const UNAVAILABLE = { status: 'failed', detail: CLI_VAULT_UNAVAILABLE_DETAIL } as const

export const CLI_VAULT_METHODS = [
  defineMethod({
    name: 'cliVault.list',
    permission: 'workspace',
    share: 'not-shared',
    params: CliVaultList,
    handler: async (_params, context) => {
      const host = await loadCliVaultAgentHost()
      return host ? host.listProfiles({ pairedDeviceId: context.pairedDeviceId }) : UNAVAILABLE
    }
  }),
  defineMethod({
    name: 'cliVault.run',
    permission: 'workspace',
    share: 'not-shared',
    params: CliVaultRun,
    handler: async ({ botToken, ...params }, context) => {
      const host = await loadCliVaultAgentHost()
      return host ? host.runProfile(callerOf(botToken, context), params) : UNAVAILABLE
    }
  }),
  defineMethod({
    name: 'cliVault.shieldStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: CliVaultShieldStatus,
    handler: async () => {
      const host = await loadCliVaultAgentHost()
      return host ? host.shieldStatus() : probeAgentSecretSandbox()
    }
  }),
  defineMethod({
    name: 'projectSecrets.list',
    permission: 'workspace',
    share: 'not-shared',
    params: ProjectSecretsList,
    handler: async (params, context) => {
      const host = await loadCliVaultAgentHost()
      return host
        ? host.listProjectSecrets(
            context.runtime.listProjects(),
            { pairedDeviceId: context.pairedDeviceId },
            params
          )
        : UNAVAILABLE
    }
  }),
  defineMethod({
    name: 'projectSecrets.run',
    permission: 'workspace',
    share: 'not-shared',
    params: ProjectSecretsRun,
    handler: async ({ botToken, ...params }, context) => {
      const host = await loadCliVaultAgentHost()
      return host
        ? host.runProjectSecrets(
            context.runtime.listProjects(),
            callerOf(botToken, context),
            params
          )
        : UNAVAILABLE
    }
  })
]
