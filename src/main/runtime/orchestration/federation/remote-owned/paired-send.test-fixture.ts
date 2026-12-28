import {
  pairedOrchestrationPeers,
  type OrchestrationEnvironmentCallOptions
} from '../environment-transport'

const CONNECTION = {
  endpoint: 'ws://fixture',
  hostPublicKeyB64: 'server-key',
  credential: { kind: 'token' as const, deviceToken: 'device-token' }
}

/** What a paired server resolves to when its calls leave over this fixture's connection. */
export const PAIRED_SEND_PEERS = pairedOrchestrationPeers(
  CONNECTION.hostPublicKeyB64,
  CONNECTION.credential.deviceToken
)

/** Runs the guard the real transports run as the request leaves. */
export async function passSendGuard(
  options: OrchestrationEnvironmentCallOptions | undefined
): Promise<void> {
  const guard = await options?.prepareGuard?.(CONNECTION)
  if (typeof guard === 'function') {
    guard()
    return
  }
  guard?.validate()
  guard?.beforeSend?.()
}
