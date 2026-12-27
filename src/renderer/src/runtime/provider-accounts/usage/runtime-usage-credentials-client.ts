import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { ParamsThen, TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import type { MiniMaxCredentialsStatus } from '../../../../../shared/agent-accounts/usage-credentials/minimax-credentials-status'
import type { ZcodePlanCredentialsStatus } from '../../../../../shared/agent-accounts/usage-credentials/zcode-plan-sites'
import type { DeepSeekCredentialsStatus } from '../../../../../shared/agent-accounts/usage-credentials/deepseek-credentials-status'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { USAGE_CREDENTIALS_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '../../rpc/compatibility/runtime-capability-proof'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'

const HOST_CREDENTIAL_TIMEOUT_MS = 20_000

/** The selected host predates saving usage keys over RPC; nothing was stored anywhere. */
export class UsageCredentialsHostOutdatedError extends Error {
  constructor() {
    super('This host needs a newer Orca to save usage keys.')
    this.name = 'UsageCredentialsHostOutdatedError'
  }
}

async function callHost<Method extends TypedReplyMethod>(
  environmentId: string,
  method: Method,
  ...rest: ParamsThen<RpcSendParams<Method>>
): Promise<RpcResultByMethod[Method]>
async function callHost<Method extends TypedReplyMethod>(
  environmentId: string,
  method: Method,
  params?: unknown
): Promise<RpcResultByMethod[Method]> {
  // Why never local on refusal: the key belongs to the host whose poller reads it.
  if (
    !(await runtimeEnvironmentSupportsCapability(
      environmentId,
      USAGE_CREDENTIALS_RUNTIME_CAPABILITY
    ))
  ) {
    throw new UsageCredentialsHostOutdatedError()
  }
  try {
    return await callRuntimeRpc<RpcResultByMethod[Method]>(
      { kind: 'environment', environmentId },
      method,
      params,
      {
        timeoutMs: HOST_CREDENTIAL_TIMEOUT_MS
      }
    )
  } catch (error) {
    if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
      throw new UsageCredentialsHostOutdatedError()
    }
    throw error
  }
}

export type MiniMaxCredentialAction =
  | 'getStatus'
  | 'saveApiKey'
  | 'clearApiKey'
  | 'saveCookie'
  | 'clearCookie'

export function callMiniMaxCredentials(
  owner: RuntimeClientTarget,
  action: MiniMaxCredentialAction,
  value = ''
): Promise<MiniMaxCredentialsStatus> {
  if (owner.kind === 'local') {
    const api = window.api.minimaxCredentials
    switch (action) {
      case 'getStatus':
        return api.getStatus()
      case 'saveApiKey':
        return api.saveApiKey(value)
      case 'clearApiKey':
        return api.clearApiKey()
      case 'saveCookie':
        return api.saveCookie(value)
      case 'clearCookie':
        return api.clearCookie()
    }
  }
  const { environmentId } = owner
  switch (action) {
    case 'getStatus':
      return callHost(environmentId, 'accounts.minimaxCredentialsStatus')
    case 'saveApiKey':
      return callHost(environmentId, 'accounts.minimaxSaveApiKey', { apiKey: value })
    case 'clearApiKey':
      return callHost(environmentId, 'accounts.minimaxClearApiKey')
    case 'saveCookie':
      return callHost(environmentId, 'accounts.minimaxSaveSessionCookie', { cookie: value })
    case 'clearCookie':
      return callHost(environmentId, 'accounts.minimaxClearSessionCookie')
  }
}

export type ZcodePlanCredentialAction = 'getStatus' | 'saveApiKey' | 'clearApiKey'

export function callZcodePlanCredentials(
  owner: RuntimeClientTarget,
  action: ZcodePlanCredentialAction,
  value = ''
): Promise<ZcodePlanCredentialsStatus> {
  if (owner.kind === 'local') {
    const api = window.api.zcodePlanCredentials
    switch (action) {
      case 'getStatus':
        return api.getStatus()
      case 'saveApiKey':
        return api.saveApiKey(value)
      case 'clearApiKey':
        return api.clearApiKey()
    }
  }
  const { environmentId } = owner
  switch (action) {
    case 'getStatus':
      return callHost(environmentId, 'accounts.zcodePlanCredentialsStatus')
    case 'saveApiKey':
      return callHost(environmentId, 'accounts.zcodePlanSaveApiKey', { apiKey: value })
    case 'clearApiKey':
      return callHost(environmentId, 'accounts.zcodePlanClearApiKey')
  }
}

export type ZcodePlanSaveRequest = {
  id?: string
  label?: string
  site?: 'zai' | 'bigmodel'
  apiKey?: string
}

export function saveZcodePlanOnOwner(
  owner: RuntimeClientTarget,
  plan: ZcodePlanSaveRequest
): Promise<ZcodePlanCredentialsStatus> {
  return owner.kind === 'local'
    ? window.api.zcodePlanCredentials.savePlan(plan)
    : callHost(owner.environmentId, 'accounts.zcodePlanSave', plan)
}

export function removeZcodePlanOnOwner(
  owner: RuntimeClientTarget,
  id: string
): Promise<ZcodePlanCredentialsStatus> {
  return owner.kind === 'local'
    ? window.api.zcodePlanCredentials.removePlan(id)
    : callHost(owner.environmentId, 'accounts.zcodePlanRemove', { id })
}

export function selectZcodePlanOnOwner(
  owner: RuntimeClientTarget,
  id: string
): Promise<ZcodePlanCredentialsStatus> {
  return owner.kind === 'local'
    ? window.api.zcodePlanCredentials.selectPlan(id)
    : callHost(owner.environmentId, 'accounts.zcodePlanSelect', { id })
}

export type DeepSeekCredentialAction = 'getStatus' | 'saveApiKey' | 'clearApiKey'

export function callDeepSeekCredentials(
  owner: RuntimeClientTarget,
  action: DeepSeekCredentialAction,
  value = ''
): Promise<DeepSeekCredentialsStatus> {
  if (owner.kind === 'local') {
    const api = window.api.deepseekCredentials
    switch (action) {
      case 'getStatus':
        return api.getStatus()
      case 'saveApiKey':
        return api.saveApiKey(value)
      case 'clearApiKey':
        return api.clearApiKey()
    }
  }
  const { environmentId } = owner
  switch (action) {
    case 'getStatus':
      return callHost(environmentId, 'accounts.deepseekCredentialsStatus')
    case 'saveApiKey':
      return callHost(environmentId, 'accounts.deepseekSaveApiKey', { apiKey: value })
    case 'clearApiKey':
      return callHost(environmentId, 'accounts.deepseekClearApiKey')
  }
}
