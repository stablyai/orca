import { Platform } from 'react-native'
import {
  DEVICE_KEY_RUNTIME_CAPABILITY,
  DEVICE_LABEL_REFRESH_RUNTIME_CAPABILITY,
  REGISTER_DEVICE_KEY_METHOD
} from '../../../src/shared/remote-runtime/pairing/device-key-capability'
import { errorMessage } from '../../../src/shared/errors/error-message'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import {
  activateHostDeviceKey,
  getOrCreatePendingHostDeviceKey,
  readActiveHostDeviceKey
} from '../host-credentials/host-device-key-store'
import { recordReportedDeviceLabel } from '../host-credentials/reported-device-label-store'
import {
  generateMobileDeviceKeyPair,
  signMobileDeviceProof,
  type MobileDeviceKeyPair
} from '../host-credentials/mobile-device-key'
import { resolveMobileDeviceLabel } from '../host-credentials/mobile-device-label'

export type RegisteredMobileDeviceKey = MobileDeviceKeyPair & {
  deviceId: string
}

type RegistrationClient = {
  sendRequest(method: string, params?: unknown): Promise<RpcResponse>
  getTranscriptHashB64?: () => string | null
  isDeviceKeyAuthenticated?: () => boolean
}

type RegistrationLogger = (
  level: 'info' | 'success' | 'warn',
  message: string,
  detail?: string
) => void

function readRegisteredDeviceId(result: unknown): string | null {
  if (!result || typeof result !== 'object' || !('deviceId' in result)) {
    return null
  }
  return typeof result.deviceId === 'string' && result.deviceId.length > 0 ? result.deviceId : null
}

async function submitDeviceKeyRegistration(args: {
  client: RegistrationClient
  keyPair: MobileDeviceKeyPair
  capabilities: readonly string[] | undefined
  deviceLabel?: string
  log?: RegistrationLogger
}): Promise<RegisteredMobileDeviceKey | null> {
  if (!args.capabilities?.includes(DEVICE_KEY_RUNTIME_CAPABILITY)) {
    return null
  }
  const transcriptHashB64 = args.client.getTranscriptHashB64?.() ?? null
  if (!transcriptHashB64) {
    return null
  }
  try {
    const deviceProofB64 = signMobileDeviceProof(
      args.keyPair.secretKeyB64,
      'register',
      transcriptHashB64
    )
    const response = await args.client.sendRequest(REGISTER_DEVICE_KEY_METHOD, {
      devicePublicKeyB64: args.keyPair.publicKeyB64,
      deviceProofB64,
      deviceLabel: args.deviceLabel ?? resolveMobileDeviceLabel()
    })
    if (!response.ok) {
      args.log?.(
        'warn',
        'Device key registration declined; keeping token auth',
        response.error.code
      )
      return null
    }
    const deviceId = readRegisteredDeviceId(response.result)
    if (!deviceId) {
      return null
    }
    args.log?.('success', 'Registered Ed25519 device key')
    return { ...args.keyPair, deviceId }
  } catch (error) {
    args.log?.('warn', 'Device key registration failed; keeping token auth', errorMessage(error))
    return null
  }
}

/** Used during fresh pairing: generates a fresh keypair without touching any prior host keychain entry until commit. */
export async function registerFreshMobileDeviceKey(args: {
  client: RegistrationClient
  capabilities: readonly string[] | undefined
  deviceLabel?: string
  log?: RegistrationLogger
  generateKeyPair?: () => MobileDeviceKeyPair
}): Promise<RegisteredMobileDeviceKey | null> {
  if (Platform.OS === 'web') {
    return null
  }
  if (!args.capabilities?.includes(DEVICE_KEY_RUNTIME_CAPABILITY)) {
    return null
  }
  if (!args.client.getTranscriptHashB64?.()) {
    return null
  }
  const keyPair = (args.generateKeyPair ?? generateMobileDeviceKeyPair)()
  return submitDeviceKeyRegistration({
    client: args.client,
    keyPair,
    capabilities: args.capabilities,
    deviceLabel: args.deviceLabel,
    log: args.log
  })
}

/** Used for already-paired hosts: reuses a pending keypair so retries stay idempotent, then activates it in Keychain. */
export async function migratePairedHostDeviceKey(args: {
  hostId: string
  client: RegistrationClient
  capabilities: readonly string[] | undefined
  isDeviceKeyAuthenticated?: boolean
  shouldAbort?: () => boolean
  deviceLabel?: string
  log?: RegistrationLogger
}): Promise<RegisteredMobileDeviceKey | null> {
  if (Platform.OS === 'web') {
    return null
  }
  if (!args.capabilities?.includes(DEVICE_KEY_RUNTIME_CAPABILITY)) {
    return null
  }
  if (!args.client.getTranscriptHashB64?.()) {
    return null
  }
  if (args.isDeviceKeyAuthenticated) {
    // Key-authenticated sessions only refresh their own active key; never mint a new pending key.
    const active = await readActiveHostDeviceKey(args.hostId)
    if (!active || args.shouldAbort?.() || args.client.isDeviceKeyAuthenticated?.() === false) {
      return null
    }
    if (args.capabilities.includes(DEVICE_LABEL_REFRESH_RUNTIME_CAPABILITY)) {
      const deviceLabel = args.deviceLabel ?? resolveMobileDeviceLabel()
      const refreshed = await submitDeviceKeyRegistration({
        ...args,
        deviceLabel,
        keyPair: active
      })
      if (refreshed) {
        await recordReportedDeviceLabel(args.hostId, refreshed.deviceId, deviceLabel)
      }
      return refreshed
    }
    return {
      publicKeyB64: active.publicKeyB64,
      secretKeyB64: active.secretKeyB64,
      deviceId: active.deviceId
    }
  }
  const existing = await getOrCreatePendingHostDeviceKey(args.hostId)
  if (!existing || args.shouldAbort?.()) {
    return null
  }
  if (existing.state === 'active') {
    return {
      publicKeyB64: existing.publicKeyB64,
      secretKeyB64: existing.secretKeyB64,
      deviceId: existing.deviceId
    }
  }
  const deviceLabel = args.deviceLabel ?? resolveMobileDeviceLabel()
  const registered = await submitDeviceKeyRegistration({
    client: args.client,
    keyPair: { publicKeyB64: existing.publicKeyB64, secretKeyB64: existing.secretKeyB64 },
    capabilities: args.capabilities,
    deviceLabel,
    log: args.log
  })
  if (!registered) {
    return null
  }
  await activateHostDeviceKey(args.hostId, existing, registered.deviceId)
  // Older hosts ignore deviceLabel on idempotent pending-key retries; only cache completion if refresh is supported.
  if (args.capabilities.includes(DEVICE_LABEL_REFRESH_RUNTIME_CAPABILITY)) {
    await recordReportedDeviceLabel(args.hostId, registered.deviceId, deviceLabel)
  }
  return registered
}

/** Prefer per-device Ed25519 key registration on pairing; fall back to ticket exchange on older hosts. */
export async function finalizeMobilePairingCredential(args: {
  platform: string
  client: RegistrationClient
  capabilities: readonly string[] | undefined
  ticket: string
  log?: RegistrationLogger
  registerDeviceKey: typeof registerFreshMobileDeviceKey
  exchangeTicket: () => Promise<string>
}): Promise<{ deviceToken: string; registeredKey: RegisteredMobileDeviceKey | null }> {
  if (args.platform !== 'web') {
    const registeredKey = await args.registerDeviceKey({
      client: args.client,
      capabilities: args.capabilities,
      log: args.log
    })
    if (registeredKey) {
      return { deviceToken: args.ticket, registeredKey }
    }
  }
  return { deviceToken: await args.exchangeTicket(), registeredKey: null }
}

/** Activates a newly registered key before saving the host; Keychain errors fall back cleanly to the bearer token. */
export async function commitPairedHostWithDeviceKey<THost extends { id: string }>(args: {
  host: THost
  registeredKey: RegisteredMobileDeviceKey | null
  activateDeviceKey: typeof activateHostDeviceKey
  savePairedHost: (host: THost, options?: { preserveDeviceKey?: boolean }) => Promise<void>
}): Promise<void> {
  let keyActivated = false
  if (args.registeredKey) {
    try {
      await args.activateDeviceKey(args.host.id, args.registeredKey, args.registeredKey.deviceId)
      keyActivated = true
      await recordReportedDeviceLabel(
        args.host.id,
        args.registeredKey.deviceId,
        resolveMobileDeviceLabel()
      )
    } catch {
      // Keychain write failed: keep the valid bearer token without aborting pairing.
    }
  }
  await args.savePairedHost(args.host, keyActivated ? { preserveDeviceKey: true } : undefined)
}
