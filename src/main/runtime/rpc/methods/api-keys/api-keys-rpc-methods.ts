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
  ApiKeysRunLease,
  ApiKeysRunStart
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
const ENDED = { status: 'ended' } as const

/** Electron installs the live wiring; a host without a key vault answers every call with UNAVAILABLE. */
async function agentKeys() {
  const deps = await loadApiKeyAgentDeps()
  if (!deps) {
    return null
  }
  const [agent, env, gateway] = await Promise.all([
    import('../../../../api-keys/api-key-agent'),
    import('../../../../api-keys/api-key-env'),
    import('../../../../api-keys/api-key-gateway')
  ])
  return { ...agent, ...env, gateway: gateway.apiKeyGateway(), deps }
}

// Not in the desktop-bridge or client-automation lists: a remote host or server page never gets these.
// Phones and teammates are refused too, as teammate-method-classes.json had them.
// No answer here ever holds a key's value (api-keys-rpc-methods.test.ts runs each one to check).
export const API_KEYS_METHODS = [
  defineMethod({
    name: 'apiKeys.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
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
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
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
    name: 'apiKeys.runStart',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ApiKeysRunStart,
    handler: async ({ botToken, ...params }, context) => {
      const keys = await agentKeys()
      if (!keys) {
        return UNAVAILABLE
      }
      return keys.apiKeyEnvForRun(keys.deps, keys.gateway, callerOf(botToken, context), params)
    }
  }),
  defineMethod({
    name: 'apiKeys.runRenew',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ApiKeysRunLease,
    handler: async ({ runId }) => {
      const keys = await agentKeys()
      return keys ? keys.renewApiKeyRun(keys.gateway, runId) : ENDED
    }
  }),
  defineMethod({
    name: 'apiKeys.runEnd',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ApiKeysRunLease,
    handler: async ({ runId }) => {
      const keys = await agentKeys()
      return keys ? keys.endApiKeyRun(keys.gateway, runId) : ENDED
    }
  })
]
