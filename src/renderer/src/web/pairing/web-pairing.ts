import {
  RuntimeHostDescriptorSchema,
  type RuntimeHostDescriptor
} from '../../../../shared/remote-runtime/host-status/runtime-host-descriptor'
import { normalizePairingBase64 } from '../../../../shared/remote-runtime/pairing/mobile-pairing-base64'
import { PAIRING_INPUT_MAX_CHARACTERS } from '../../../../shared/remote-runtime/pairing/mobile-pairing-protocol-limits'
import type { DeviceScope } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { classifyRuntimeHostRePair } from '../../../../shared/remote-runtime/host-status/runtime-host-pairing-identity'
import {
  parseHostAccessLink,
  type HostAccessLinkErrorKind
} from '#shared/remote-runtime/pairing/remote-pairing-address'
import type { StoredWebRuntimeEnvironment } from './web-runtime-environment'

type SavedServerIdentity = Pick<
  StoredWebRuntimeEnvironment,
  'hostDescriptor' | 'pairedDeviceId'
> & {
  endpoints: readonly Pick<
    StoredWebRuntimeEnvironment['endpoints'][number],
    'endpoint' | 'publicKeyB64'
  >[]
}

const PAIRING_OFFER_VERSION = 2

export type WebPairingOffer = {
  v: typeof PAIRING_OFFER_VERSION
  endpoint: string
  deviceToken: string
  publicKeyB64: string
  pairedDeviceId?: string
  scope?: DeviceScope
  hostDescriptor?: RuntimeHostDescriptor
}

type WebPairingStartupDecision =
  | { kind: 'auto-save-runtime-offer'; offer: WebPairingOffer }
  | { kind: 'show-connect'; initialPairingInput: string | null }
  | { kind: 'confirm-replace-saved-server'; initialPairingInput: string }
  // `spentLink`: this browser already traded in the link it was opened with.
  | { kind: 'use-stored-environment'; spentLink?: true }

export function parseWebPairingInput(input: string): WebPairingOffer | null {
  if (input.length > PAIRING_INPUT_MAX_CHARACTERS) {
    return null
  }
  const trimmed = input.trim()
  if (!trimmed) {
    return null
  }

  try {
    if (trimmed.toLowerCase().startsWith('orca://')) {
      const code = extractPairingCodeFromUrl(trimmed)
      return code ? decodePairingPayload(code) : null
    }
    return decodePairingPayload(trimmed)
  } catch {
    return null
  }
}

export function readPairingInputFromLocation(
  location: Pick<Location, 'search' | 'hash'>
): string | null {
  const linked = readLinkedPairingInput(location)
  if (linked || location.search.length + location.hash.length > PAIRING_INPUT_MAX_CHARACTERS) {
    return linked
  }
  return location.hash.replace(/^#/, '').trim() || null
}

/** Why this page's pairing link can't be read; null for a readable link or unrelated fragment. */
export function readPairingLinkProblem(
  location: Pick<Location, 'search' | 'hash'>
): HostAccessLinkErrorKind | null {
  const linked = readLinkedPairingInput(location)
  return linked && !parseWebPairingInput(linked) ? pairingInputProblem(linked) : null
}

export function pairingInputProblem(unreadableInput: string): HostAccessLinkErrorKind {
  const parsed = parseHostAccessLink(unreadableInput)
  return parsed.ok ? 'invalid-input' : parsed.kind
}

function readLinkedPairingInput(location: Pick<Location, 'search' | 'hash'>): string | null {
  if (location.search.length + location.hash.length > PAIRING_INPUT_MAX_CHARACTERS) {
    return null
  }
  const search = new URLSearchParams(location.search)
  for (const key of ['pairing', 'pair', 'code', 'token']) {
    const value = search.get(key)
    if (value?.trim()) {
      return value.trim()
    }
  }

  const hash = location.hash.replace(/^#/, '').trim()
  if (!hash) {
    return null
  }
  if (hash.startsWith('orca://pair')) {
    return hash
  }
  const hashParams = new URLSearchParams(hash)
  for (const key of ['pairing', 'pair', 'code', 'token']) {
    const value = hashParams.get(key)
    if (value?.trim()) {
      return value.trim()
    }
  }
  return null
}

export function decideWebPairingStartup(args: {
  initialPairingInput: string | null
  storedEnvironment: SavedServerIdentity | null
  /** This browser traded the saved pairing's link for a token of its own. */
  storedLinkExchanged?: boolean
}): WebPairingStartupDecision {
  const { initialPairingInput, storedEnvironment } = args
  const offer = initialPairingInput ? parseWebPairingInput(initialPairingInput) : null
  // Why: a link must not silently repoint a browser that is already paired to another server.
  if (
    offer &&
    initialPairingInput &&
    storedEnvironment &&
    !isSameSavedServer(storedEnvironment, offer)
  ) {
    return { kind: 'confirm-replace-saved-server', initialPairingInput }
  }
  // Why: the host retired that link for this browser's token, so pairing with it again would fail.
  if (
    args.storedLinkExchanged &&
    offer?.pairedDeviceId &&
    storedEnvironment?.pairedDeviceId === offer.pairedDeviceId
  ) {
    return { kind: 'use-stored-environment', spentLink: true }
  }
  if (offer?.scope === 'runtime') {
    return { kind: 'auto-save-runtime-offer', offer }
  }
  if (offer) {
    return { kind: 'show-connect', initialPairingInput }
  }
  return storedEnvironment
    ? { kind: 'use-stored-environment' }
    : { kind: 'show-connect', initialPairingInput: null }
}

function isSameSavedServer(environment: SavedServerIdentity, offer: WebPairingOffer): boolean {
  return (
    environment.endpoints.some((entry) => entry.endpoint === offer.endpoint) &&
    classifyRuntimeHostRePair(
      {
        publicKeys: environment.endpoints.map((entry) => entry.publicKeyB64),
        pin: environment.hostDescriptor
      },
      offer
    ).kind === 'same-host'
  )
}

export function clearPairingInputFromAddressBar(): void {
  if (!window.location.hash && !window.location.search) {
    return
  }
  const cleanUrl = `${window.location.origin}${window.location.pathname}`
  // Why: pairing payloads include the runtime auth token. Clear them after
  // import so refresh/share/browser history no longer expose the secret.
  window.history.replaceState(null, document.title, cleanUrl)
}

function decodePairingPayload(base64url: string): WebPairingOffer | null {
  const json = new TextDecoder().decode(base64UrlToBytes(base64url))
  const parsed = JSON.parse(json) as Partial<WebPairingOffer>
  if (
    parsed.v !== PAIRING_OFFER_VERSION ||
    typeof parsed.endpoint !== 'string' ||
    parsed.endpoint.length === 0 ||
    typeof parsed.deviceToken !== 'string' ||
    parsed.deviceToken.length === 0 ||
    typeof parsed.publicKeyB64 !== 'string' ||
    parsed.publicKeyB64.length === 0
  ) {
    return null
  }
  const scope = parseWebPairingScope(parsed.scope)
  const pairedDeviceId =
    typeof parsed.pairedDeviceId === 'string' && parsed.pairedDeviceId.length > 0
      ? parsed.pairedDeviceId
      : null
  // Why safeParse: a descriptor this build cannot read is dropped, never a reason to refuse pairing.
  const hostDescriptor = RuntimeHostDescriptorSchema.safeParse(parsed.hostDescriptor).data
  return {
    v: PAIRING_OFFER_VERSION,
    endpoint: normalizeWebSocketEndpoint(parsed.endpoint),
    deviceToken: parsed.deviceToken,
    publicKeyB64: parsed.publicKeyB64,
    ...(pairedDeviceId ? { pairedDeviceId } : {}),
    ...(scope ? { scope } : {}),
    ...(hostDescriptor ? { hostDescriptor } : {})
  }
}

function parseWebPairingScope(value: unknown): DeviceScope | null {
  return value === 'mobile' || value === 'runtime' ? value : null
}

function extractPairingCodeFromUrl(url: string): string | null {
  if (url.length > PAIRING_INPUT_MAX_CHARACTERS) {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  // Why: prefix checks accepted routes like `orca://pairing?...`; only the
  // pairing deep-link host may carry runtime auth material.
  if (parsed.protocol !== 'orca:' || parsed.hostname !== 'pair') {
    return null
  }
  if (parsed.pathname !== '' && parsed.pathname !== '/') {
    return null
  }
  const code = parsed.searchParams.get('code')
  if (code) {
    return code
  }
  return parsed.hash ? parsed.hash.slice(1) || null : null
}

function base64UrlToBytes(value: string): Uint8Array {
  const binary = globalThis.atob(normalizePairingBase64(value))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

function normalizeWebSocketEndpoint(endpoint: string): string {
  if (endpoint.startsWith('http://')) {
    return `ws://${endpoint.slice('http://'.length)}`
  }
  if (endpoint.startsWith('https://')) {
    return `wss://${endpoint.slice('https://'.length)}`
  }
  return endpoint
}
