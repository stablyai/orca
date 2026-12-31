import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { RpcMethodShare } from '#shared/bots/sharing/bot-share-rpc-methods'
import { RELAYED_HOSTS_UNREADABLE } from '../../mobile-desktop-relay/relayed-access-refusal'
import { denyRpcMethodForCaller, type RpcCallerScope } from '../callers/rpc-caller-scope'
import type { RpcMethodPermission } from '../callers/rpc-method-permission'
import type { RpcRequest } from '../core'
import type { DeviceEntry } from './pairing/device-entry'
import {
  isPairedDesktopOnlyAgentLaunchMutationType,
  PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS
} from '#shared/settings/host-owned-settings'

type RuntimeClientRelayAdmission =
  | { kind: 'run-here' }
  | { kind: 'relay'; environmentId: string }
  | {
      kind: 'refused'
      code: 'invalid_argument' | 'forbidden' | 'remote_runtime_unavailable'
      message: string
    }

// Granted for this computer only, so a relayed call never carries them to a host.
const PERMISSIONS_NEVER_RELAYED: ReadonlySet<RpcMethodPermission> = new Set([
  'pairing-admin',
  'desktop-control'
])
// Pairing and the relay itself are this computer's own business, whatever their permission.
const METHOD_PREFIXES_NEVER_RELAYED = ['pairing.', 'mobileRelay.']

export type RuntimeClientRelayAdmissionInput = {
  request: Pick<RpcRequest, 'method' | 'executionHost' | 'params'>
  device: Pick<DeviceEntry, 'scope' | 'parentDeviceId'>
  callerScope: RpcCallerScope
  /** Only an encrypted socket may be relayed, as for phones. */
  encrypted: boolean
  /** Null when this computer does not relay. */
  isOwnWslHost: ((environmentId: string) => Promise<boolean>) | null
  /** This computer's registered policy for the method; null when it registers none. */
  methodPolicy: (method: string) => Promise<{
    permission?: RpcMethodPermission
    share?: RpcMethodShare
  } | null>
}

/** Whether a paired desktop/web client's call that names an execution host is relayed.
 *  The relay skips this computer's dispatcher, so every check it would make is made here and
 *  anything unproven is refused: a call naming a host never silently runs here instead. */
export async function admitRuntimeClientRelay(
  input: RuntimeClientRelayAdmissionInput
): Promise<RuntimeClientRelayAdmission> {
  const { request, device } = input
  const { executionHost, method } = request
  if (executionHost === undefined) {
    return { kind: 'run-here' }
  }
  if (device.scope !== 'runtime' || device.parentDeviceId !== undefined) {
    return forbidden('Only a directly paired desktop or web client is relayed to a host')
  }
  const target = parseExecutionHostId(typeof executionHost === 'string' ? executionHost : null)
  if (!target) {
    return {
      kind: 'refused',
      code: 'invalid_argument',
      message: 'Invalid executionHost'
    }
  }
  // This computer resolves its own local and SSH targets itself, as before.
  if (target.kind !== 'runtime') {
    return { kind: 'run-here' }
  }
  if (METHOD_PREFIXES_NEVER_RELAYED.some((prefix) => method.startsWith(prefix))) {
    return forbidden(`Method '${method}' is never relayed to a host`)
  }
  if (!input.encrypted || !input.isOwnWslHost) {
    return {
      kind: 'refused',
      code: 'remote_runtime_unavailable',
      message: 'This computer does not relay this connection to its hosts'
    }
  }
  const policy = await input.methodPolicy(method)
  // Unregistered here means unchecked: the host would be the only gate, so refuse before relaying.
  if (!policy?.permission) {
    return forbidden(`Method '${method}' is not served by this computer, so it is not relayed`)
  }
  if (PERMISSIONS_NEVER_RELAYED.has(policy.permission)) {
    return forbidden(`Method '${method}' needs '${policy.permission}', which is never relayed`)
  }
  const denial = denyRpcMethodForCaller(input.callerScope, method, policy.permission, policy.share)
  if (denial) {
    return forbidden(denial)
  }
  // Defence in depth: the host refuses these from a relayed browser too (its child is browser-marked).
  if (isBrowserOnlyRefusal(input.callerScope, method, request.params)) {
    return forbidden('Change this setting from the Orca desktop app.')
  }
  // Last, after every cheap check: only this computer's own WSL hosts, never another server.
  let own: boolean
  try {
    own = await input.isOwnWslHost(target.environmentId)
  } catch {
    // Unread, not disowned: still refused, but the client may ask again.
    return {
      kind: 'refused',
      code: 'remote_runtime_unavailable',
      message: RELAYED_HOSTS_UNREADABLE
    }
  }
  if (!own) {
    return forbidden('Only this computer’s own WSL hosts are relayed to paired clients')
  }
  return { kind: 'relay', environmentId: target.environmentId }
}

const SettingsFields = lazyZodSchema(() => z.record(z.string(), z.unknown()))

// Every local gate that reads `browser`: settings.update or scoped settings.mutateAgentLaunch mutations.
function isBrowserOnlyRefusal(scope: RpcCallerScope, method: string, params: unknown): boolean {
  if (scope.kind !== 'runtime-paired' || !scope.browser) {
    return false
  }
  const fields = SettingsFields.safeParse(params).data
  if (fields === undefined) {
    return false
  }
  if (method === 'settings.update') {
    return (
      PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS.some((key) => fields[key] !== undefined) ||
      fields.chatNaming !== undefined
    )
  }
  if (method === 'settings.mutateAgentLaunch') {
    return isPairedDesktopOnlyAgentLaunchMutationType(fields.type)
  }
  return false
}

function forbidden(message: string): RuntimeClientRelayAdmission {
  return { kind: 'refused', code: 'forbidden', message }
}
