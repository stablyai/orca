import Constants from 'expo-constants'
import * as Device from 'expo-device'
import { Platform } from 'react-native'
import * as z from 'zod'
import {
  DECLARE_MOBILE_DEVICE_METHOD,
  parseMobileDeviceIdentity,
  type MobileDeviceIdentity
} from '../../../src/shared/remote-runtime/pairing/mobile-device-identity-contract'
import type { UnvalidatedRpcRequestPort } from '../transport/rpc/unvalidated-rpc-request-port'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'

const REQUEST_TIMEOUT_MS = 5_000

export const mobileDeviceDeclaration = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'pairing.declare-mobile-device-or-skip',
    method: DECLARE_MOBILE_DEVICE_METHOD,
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('mobile-device-declared', z.object({}).passthrough())
  })
)

/** Which model this phone is and which app build it runs. Null when nothing is known. */
export function currentMobileDeviceIdentity(): MobileDeviceIdentity | null {
  const config = Constants.expoConfig
  const platformConfig = Platform.OS === 'ios' ? config?.ios : config?.android
  const appId = Platform.OS === 'ios' ? config?.ios?.bundleIdentifier : config?.android?.package
  const build =
    Platform.OS === 'ios' ? config?.ios?.buildNumber : String(config?.android?.versionCode ?? '')
  return parseMobileDeviceIdentity({
    modelName: Device.modelName ?? undefined,
    appId,
    appName: config?.name,
    buildNumber: platformConfig ? build : undefined
  })
}

/** Tell the host which model and app build this is. Hosts from before the method refuse it, and the row shows no sub-line. */
export async function declareMobileDevice(
  client: UnvalidatedRpcRequestPort,
  identity: MobileDeviceIdentity | null = currentMobileDeviceIdentity()
): Promise<boolean> {
  if (!identity) {
    return false
  }
  const reply = await mobileDeviceDeclaration
    .request(client, identity, {
      timeoutMs: REQUEST_TIMEOUT_MS,
      failWhenDisconnected: true
    })
    .catch(() => null)
  return Boolean(reply && mobileDeviceDeclaration.interpret(reply)?.accepted)
}
