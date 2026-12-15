import { hostReadsTokenCapabilities } from '../../../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import type { DesktopMobileE2EEV2Session } from './mobile-e2ee-v2-desktop-session'
import { publicKeyFromBase64 } from '../../../../../shared/remote-runtime/e2ee/node/e2ee-crypto'
import { parseRemoteRuntimeJsonText } from '../../../../../shared/remote-runtime/requests/remote-runtime-request-frames'
import {
  isDeviceProofB64,
  verifyDeviceProof
} from '../../../../../shared/remote-runtime/pairing/device-key-proof'
import {
  parseTeammateViewAuth,
  type TeammateViewAuth
} from '../../../../../shared/remote-runtime/pairing/teammate-view-auth'

export type ClassifiedE2EEAuth =
  | {
      kind: 'token'
      deviceToken: string
      clientCapabilities?: unknown
      mobileAccessProof?: string
      teammateView?: TeammateViewAuth
    }
  | {
      kind: 'device-key'
      deviceId: string
      deviceProofB64: string
      clientCapabilities?: unknown
      mobileAccessProof?: string
      teammateView?: TeammateViewAuth
    }
  | { kind: 'invalid' }

const V2_TOKEN_KEYS = 'deviceToken,transcriptHashB64,type,v'
const V2_DEVICE_KEY_KEYS = new Set([
  'clientCapabilities',
  'mobileAccessProof',
  'deviceId',
  'deviceProofB64',
  'teammateView'
])
// Bound unauthenticated bearer candidates before registry lookup (tokens are 48-128 hex chars).
const MAX_E2EE_AUTH_DEVICE_TOKEN_LENGTH = 512

function isValidAuthDeviceToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_E2EE_AUTH_DEVICE_TOKEN_LENGTH
  )
}

/** The one parser for e2ee_auth: every accepted shape, nothing mixed. */
export function classifyE2EEAuth(
  plaintext: string,
  v2Session: Pick<DesktopMobileE2EEV2Session, 'transcriptHashB64'> | null,
  // Direct sockets; over Relay only for the test pairing (runtime-relay-endpoint.ts).
  v2TokenCapabilities = false
): ClassifiedE2EEAuth {
  let auth: Record<string, unknown>
  try {
    const parsed: unknown = parseRemoteRuntimeJsonText(plaintext)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { kind: 'invalid' }
    }
    auth = { ...parsed }
  } catch {
    return { kind: 'invalid' }
  }
  if (auth.type !== 'e2ee_auth') {
    return { kind: 'invalid' }
  }
  if (!v2Session) {
    // Why: legacy framing keeps today's token shape; key auth and a teammate view exist only
    // inside a v2 transcript, so a legacy auth naming a view never signs in as the plain device.
    return isValidAuthDeviceToken(auth.deviceToken) &&
      !('teammateView' in auth) &&
      !('mobileAccessProof' in auth) &&
      auth.v === undefined &&
      auth.transcriptHashB64 === undefined &&
      auth.deviceId === undefined &&
      auth.deviceProofB64 === undefined
      ? {
          kind: 'token',
          deviceToken: auth.deviceToken,
          clientCapabilities: auth.clientCapabilities
        }
      : { kind: 'invalid' }
  }
  if (auth.v !== 2 || auth.transcriptHashB64 !== v2Session.transcriptHashB64) {
    return { kind: 'invalid' }
  }
  const mobileAccessProof = auth.mobileAccessProof
  if (
    mobileAccessProof !== undefined &&
    (typeof mobileAccessProof !== 'string' || !mobileAccessProof || mobileAccessProof.length > 8192)
  ) {
    return { kind: 'invalid' }
  }
  const keys = Object.keys(auth).sort()
  const teammateView = 'teammateView' in auth ? parseTeammateViewAuth(auth.teammateView) : undefined
  // Why: runtime clients (desktop, CLI, web) carry capabilities on v2 token auth as on legacy; an
  // owner's paired device acting in a teammate's workspace names it (teammate-view-auth.ts).
  const tokenKeys = keys
    .filter((key) => key !== 'mobileAccessProof')
    .filter((key) => !(v2TokenCapabilities && key === 'clientCapabilities'))
    .filter((key) => !(teammateView && key === 'teammateView'))
    .join(',')
  if (tokenKeys === V2_TOKEN_KEYS && isValidAuthDeviceToken(auth.deviceToken)) {
    return {
      kind: 'token',
      deviceToken: auth.deviceToken,
      ...('clientCapabilities' in auth ? { clientCapabilities: auth.clientCapabilities } : {}),
      ...(teammateView ? { teammateView } : {}),
      ...(mobileAccessProof ? { mobileAccessProof } : {})
    }
  }
  const rest = keys.filter((key) => key !== 'type' && key !== 'v' && key !== 'transcriptHashB64')
  if (
    teammateView !== null &&
    rest.every((key) => V2_DEVICE_KEY_KEYS.has(key)) &&
    typeof auth.deviceId === 'string' &&
    auth.deviceId.length > 0 &&
    auth.deviceId.length <= 128 &&
    isDeviceProofB64(auth.deviceProofB64)
  ) {
    return {
      kind: 'device-key',
      deviceId: auth.deviceId,
      deviceProofB64: auth.deviceProofB64,
      clientCapabilities: auth.clientCapabilities,
      ...(teammateView ? { teammateView } : {}),
      ...(mobileAccessProof ? { mobileAccessProof } : {})
    }
  }
  return { kind: 'invalid' }
}

export type MobileE2EEAuthFailureCode =
  | 'bad_auth'
  | 'unauthorized'
  | 'device_revoked'
  | 'registry_unavailable'
  | 'bad_proof'

export type DeviceKeyResolution<TDevice> =
  | { kind: 'found'; device: TDevice; devicePublicKeyB64: string }
  | { kind: 'unknown' }
  | { kind: 'not-keyed' }
  // The device exists but may not authenticate on this transport (e.g. another Relay binding).
  | { kind: 'refused' }
  | { kind: 'unavailable' }

export function authenticateMobileE2EE<
  TDevice extends {
    deviceToken?: string
    scope?: string
    parentDeviceId?: string
    botShare?: unknown
    teammateView?: TeammateViewAuth
  }
>(args: {
  plaintext: string
  v2Session: DesktopMobileE2EEV2Session | null
  v2TokenCapabilities?: boolean
  /** Decides v2TokenCapabilities when it isn't given (runtime-relay-endpoint.ts). */
  transport?: 'direct' | 'relay'
  resolveDevice: (token: string) => TDevice | null
  // Absent on a host that does not accept device keys: key auth is then bad_auth, as before.
  resolveDeviceKey?: (deviceId: string) => DeviceKeyResolution<TDevice>
}):
  | { ok: true; device: TDevice; clientCapabilities: unknown; mobileAccessProof?: string }
  | { ok: false; code: MobileE2EEAuthFailureCode; deviceId?: string } {
  const auth = classifyE2EEAuth(
    args.plaintext,
    args.v2Session,
    args.v2TokenCapabilities ??
      (args.transport ? hostReadsTokenCapabilities(args.transport) : false)
  )
  if (auth.kind === 'token') {
    const device = args.resolveDevice(auth.deviceToken)
    // Why: a keyed row has no token, so presenting one can never match it.
    if (device?.deviceToken !== auth.deviceToken) {
      return { ok: false, code: 'unauthorized' }
    }
    // Only a paired computer's v2 Relay auth carries capabilities; a phone's keeps its exact shape.
    if (
      args.v2Session &&
      args.transport === 'relay' &&
      auth.clientCapabilities !== undefined &&
      device.scope !== 'runtime'
    ) {
      return { ok: false, code: 'bad_auth' }
    }
    if (auth.teammateView && !mayViewTeammates(device, auth.teammateView)) {
      return { ok: false, code: 'bad_auth' }
    }
    return {
      ok: true,
      device: auth.teammateView ? { ...device, teammateView: auth.teammateView } : device,
      clientCapabilities: auth.clientCapabilities,
      ...(auth.mobileAccessProof ? { mobileAccessProof: auth.mobileAccessProof } : {})
    }
  }
  if (auth.kind === 'invalid' || !args.resolveDeviceKey || !args.v2Session) {
    return { ok: false, code: 'bad_auth' }
  }
  const resolution = args.resolveDeviceKey(auth.deviceId)
  if (resolution.kind === 'unavailable') {
    return { ok: false, code: 'registry_unavailable' }
  }
  if (resolution.kind === 'unknown') {
    return { ok: false, code: 'device_revoked', deviceId: auth.deviceId }
  }
  if (resolution.kind === 'not-keyed') {
    return { ok: false, code: 'bad_auth' }
  }
  if (resolution.kind === 'refused') {
    return { ok: false, code: 'unauthorized' }
  }
  const verified = verifyDeviceProof({
    devicePublicKeyB64: resolution.devicePublicKeyB64,
    deviceProofB64: auth.deviceProofB64,
    purpose: 'auth',
    transcriptHashB64: args.v2Session.transcriptHashB64
  })
  if (!verified) {
    return { ok: false, code: 'bad_proof' }
  }
  if (auth.teammateView && !mayViewTeammates(resolution.device, auth.teammateView)) {
    return { ok: false, code: 'bad_auth' }
  }
  return {
    ok: true,
    device: auth.teammateView
      ? { ...resolution.device, teammateView: auth.teammateView }
      : resolution.device,
    clientCapabilities: auth.clientCapabilities,
    ...(auth.mobileAccessProof ? { mobileAccessProof: auth.mobileAccessProof } : {})
  }
}

/** Who may name a teammate's workspace for the connection (teammate-view-auth.ts): a teammate's
 *  share device, by person alone (its share names the agent), or one of the owner's own paired
 *  devices, naming the agent too; never a phone or client relayed through another computer. */
function mayViewTeammates(
  device: { scope?: string; parentDeviceId?: string; botShare?: unknown },
  view: TeammateViewAuth
): boolean {
  if (device.botShare) {
    return view.botId === undefined
  }
  return (
    view.botId !== undefined &&
    (device.scope === 'runtime' || device.scope === 'mobile') &&
    device.parentDeviceId === undefined
  )
}

// Seal revocation so only the pinned host can make clients delete keys; storage failures must not become Unauthorized re-pair prompts.
export function describeMobileE2EEAuthFailure(failure: {
  code: MobileE2EEAuthFailureCode
  deviceId?: string
}): { sealedError: unknown; closeReason: string } {
  const closeReason =
    failure.code === 'unauthorized' || failure.code === 'device_revoked'
      ? 'Unauthorized'
      : failure.code === 'registry_unavailable'
        ? 'Device registry unavailable'
        : 'Invalid e2ee_auth'
  return {
    sealedError: {
      type: 'e2ee_error',
      error: { code: failure.code, ...(failure.deviceId ? { deviceId: failure.deviceId } : {}) }
    },
    closeReason
  }
}

export function decodeMobileE2EEPublicKey(value: string): Uint8Array | null {
  try {
    return publicKeyFromBase64(value)
  } catch {
    return null
  }
}
