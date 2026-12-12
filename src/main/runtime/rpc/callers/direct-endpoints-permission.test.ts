import { expect, it } from 'vitest'
import { PAIRING_GET_DIRECT_ENDPOINTS_METHOD } from '../../../../shared/remote-runtime/pairing/pairing-direct-endpoints-contract'
import type { DeviceEntry } from '../server/pairing/device-entry'
import { callerScopeOf } from '../server/pairing/device-principal'
import { denyRpcMethodForCaller, type RpcCallerScope } from './rpc-caller-scope'

const desktop: DeviceEntry = {
  deviceId: 'desk',
  name: 'Desktop',
  scope: 'runtime',
  pairedAt: 1,
  lastSeenAt: 1,
  pairingReach: 'network'
}

function denied(
  scope: RpcCallerScope,
  method: string = PAIRING_GET_DIRECT_ENDPOINTS_METHOD
): boolean {
  return denyRpcMethodForCaller(scope, method, 'pairing-admin', 'not-shared') !== null
}

it('allows only the direct-address read for a full network desktop pairing', () => {
  const paired = callerScopeOf(desktop)
  expect(denied(paired)).toBe(false)
  expect(denied(paired, 'pairing.getEndpoints')).toBe(true)
  expect(denied(paired, 'pairing.revokeDevice')).toBe(true)
  expect(denied(callerScopeOf({ ...desktop, scope: 'mobile' }))).toBe(false)
  for (const caller of [
    callerScopeOf(desktop, true),
    callerScopeOf({ ...desktop, ephemeral: true }),
    callerScopeOf({ ...desktop, delegatedBrowser: true }),
    callerScopeOf({ ...desktop, pairingReach: undefined }),
    callerScopeOf({ ...desktop, pairingReach: 'this-computer' }),
    callerScopeOf({ ...desktop, pairingReach: 'relay' }),
    callerScopeOf({ ...desktop, parentDeviceId: 'parent' }),
    callerScopeOf({ ...desktop, parentDeviceId: 'parent', scope: 'mobile' })
  ]) {
    expect(denied(caller)).toBe(true)
  }
  expect(denied({ kind: 'bot-share', botId: 'bot', accountId: 'viewer' })).toBe(true)
})
