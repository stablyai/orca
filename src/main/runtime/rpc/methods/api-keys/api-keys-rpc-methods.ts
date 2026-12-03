import { defineMethod, type RpcContext } from '../../core'
import { browserPasswordAgentBotOf } from '../../../../browser-passwords/browser-password-agent-bot'
import { getActiveRpcAgentSessionId, getActiveRpcCaller } from '../../callers/active-call'
import type { ApiKeyAgentCaller } from '../../../../api-keys/api-key-agent'
import {
  API_KEYS_UNAVAILABLE_DETAIL,
  loadApiKeyAgentDeps
} from '../../../../api-keys/api-key-agent-host'
import {
  ApiKeysHttp,
  ApiKeysList,
  ApiKeysRunEnv
} from '../../../../../shared/rpc-contract/api-keys/api-keys-params'

/** The token is checked here and goes no further: only the bot it names reaches the key's rule. */
function callerOf(
  botToken: string | undefined,
  { runtime, pairedDeviceId }: RpcContext
): ApiKeyAgentCaller {
  return {
    rpc: getActiveRpcCaller(),
    agentSessionId: getActiveRpcAgentSessionId(),
    bot: browserPasswordAgentBotOf(runtime, botToken, pairedDeviceId),
    pairedDeviceId
  }
}

const UNAVAILABLE = { status: 'failed', detail: API_KEYS_UNAVAILABLE_DETAIL } as const

/** Electron installs the live wiring; a host without a key vault answers every call with UNAVAILABLE. */
async function agentKeys() {
  const deps = await loadApiKeyAgentDeps()
  if (!deps) {
    return null
  }
  const [agent, env] = await Promise.all([
    import('../../../../api-keys/api-key-agent'),
    import('../../../../api-keys/api-key-env')
  ])
  return { ...agent, ...env, deps }
}

// Not in the desktop-bridge or client-automation lists: a remote host or server page never gets these.
export const API_KEYS_METHODS = [
  defineMethod({
    name: 'apiKeys.list',
    permission: 'workspace',
    params: ApiKeysList,
    handler: async (_params, context) => {
      const keys = await agentKeys()
      if (!keys) {
        return UNAVAILABLE
      }
      return keys.listApiKeysForAgent(keys.deps, {
        pairedDeviceId: context.pairedDeviceId
      })
    }
  }),
  defineMethod({
    name: 'apiKeys.http',
    permission: 'workspace',
    params: ApiKeysHttp,
    handler: async ({ botToken, ...params }, context) => {
      const keys = await agentKeys()
      if (!keys) {
        return UNAVAILABLE
      }
      return keys.callApiWithKey(keys.deps, callerOf(botToken, context), {
        key: params.key,
        url: params.url,
        method: (params.method ?? 'GET').toUpperCase(),
        headers: params.headers ?? [],
        ...(params.body !== undefined ? { body: params.body } : {})
      })
    }
  }),
  defineMethod({
    name: 'apiKeys.runEnv',
    permission: 'workspace',
    params: ApiKeysRunEnv,
    handler: async ({ botToken, ...params }, context) => {
      const keys = await agentKeys()
      if (!keys) {
        return UNAVAILABLE
      }
      return keys.apiKeyEnvForRun(keys.deps, callerOf(botToken, context), params)
    }
  })
]
