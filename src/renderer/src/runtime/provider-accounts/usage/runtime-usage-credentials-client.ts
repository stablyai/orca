import type { MiniMaxCredentialsStatus } from '../../../../../shared/agent-accounts/usage-credentials/minimax-credentials-status'
import type { ZcodePlanCredentialsStatus } from '../../../../../shared/agent-accounts/usage-credentials/zcode-plan-sites'
import type { DeepSeekCredentialsStatus } from '../../../../../shared/agent-accounts/usage-credentials/deepseek-credentials-status'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  ENDPOINT_PROFILES_RUNTIME_CAPABILITY,
  USAGE_CREDENTIALS_RUNTIME_CAPABILITY
} from '../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import type {
  EndpointProfileAddInput,
  EndpointProfileSelectInput,
  EndpointProfilesState,
  EndpointProfileTestResult,
  EndpointProfileUpdateInput
} from '../../../../../shared/endpoint-profiles/endpoint-profile-types'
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

async function callHost<TResult>(
  environmentId: string,
  method: string,
  params?: unknown,
  capability: string = USAGE_CREDENTIALS_RUNTIME_CAPABILITY
): Promise<TResult> {
  // Why never local on refusal: the key belongs to the host whose poller reads it.
  if (!(await runtimeEnvironmentSupportsCapability(environmentId, capability))) {
    throw new UsageCredentialsHostOutdatedError()
  }
  try {
    return await callRuntimeRpc<TResult>({ kind: 'environment', environmentId }, method, params, {
      timeoutMs: HOST_CREDENTIAL_TIMEOUT_MS
    })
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

export type EndpointProfileCall =
  | { action: 'getState' }
  | { action: 'add'; input: EndpointProfileAddInput }
  | { action: 'update'; input: EndpointProfileUpdateInput }
  | { action: 'remove'; input: { id: string } }
  | { action: 'select'; input: EndpointProfileSelectInput }
  | { action: 'test'; input: { id: string } }

export function callEndpointProfiles(
  owner: RuntimeClientTarget,
  call: Exclude<EndpointProfileCall, { action: 'test' }>
): Promise<EndpointProfilesState>
export function callEndpointProfiles(
  owner: RuntimeClientTarget,
  call: Extract<EndpointProfileCall, { action: 'test' }>
): Promise<EndpointProfileTestResult>
export function callEndpointProfiles(
  owner: RuntimeClientTarget,
  call: EndpointProfileCall
): Promise<EndpointProfilesState | EndpointProfileTestResult> {
  if (owner.kind === 'local') {
    const api = window.api.endpointProfiles
    switch (call.action) {
      case 'getState':
        return api.getState()
      case 'add':
        return api.add(call.input)
      case 'update':
        return api.update(call.input)
      case 'remove':
        return api.remove(call.input)
      case 'select':
        return api.select(call.input)
      case 'test':
        return api.test(call.input)
    }
  }
  const { environmentId } = owner
  const capability = ENDPOINT_PROFILES_RUNTIME_CAPABILITY
  switch (call.action) {
    case 'getState':
      return callHost(environmentId, 'accounts.endpointProfilesState', undefined, capability)
    case 'add':
      return callHost(environmentId, 'accounts.endpointProfileAdd', call.input, capability)
    case 'update':
      return callHost(environmentId, 'accounts.endpointProfileUpdate', call.input, capability)
    case 'remove':
      return callHost(environmentId, 'accounts.endpointProfileRemove', call.input, capability)
    case 'select':
      return callHost(environmentId, 'accounts.endpointProfileSelect', call.input, capability)
    case 'test':
      return callHost(environmentId, 'accounts.endpointProfileTest', call.input, capability)
  }
}
