import {
  pairedRuntimeConnectionFromOffer,
  type PairedRuntimeConnection
} from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { LAST_USED_PERSIST_INTERVAL_MS } from '../../../../shared/remote-runtime/host-store/runtime-environment-used-throttle'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  RuntimeHostDescriptorSchema,
  type RuntimeHostDescriptor
} from '../../../../shared/remote-runtime/host-status/runtime-host-descriptor'
import { classifyRuntimeHostRePair } from '../../../../shared/remote-runtime/host-status/runtime-host-pairing-identity'
import type { WebPairingOffer } from './web-pairing'
import { readWebDeviceKeySupport } from '../runtime/security/web-device-key-support'
import { MIGRATED_DEVICE_TOKEN_PREFIX } from '../runtime/security/web-runtime-credential-source'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { translate } from '@/i18n/i18n'

export type StoredWebRuntimeEnvironment = Omit<PublicKnownRuntimeEnvironment, 'endpoints'> & {
  /** Ids minted by re-pairs before re-pairing kept the id; read-only, never extended. */
  compatibleEnvironmentIds?: string[]
  /** The server's descriptor pinned at pairing; see classifyRuntimeHostRePair. */
  hostDescriptor?: RuntimeHostDescriptor
  /** Paired where no key can be persisted: kept in memory only, never in localStorage. */
  sessionOnly?: true
  endpoints: {
    id: string
    kind: 'websocket'
    label: string
    endpoint: string
    deviceToken: string
    publicKeyB64: string
  }[]
}

/** Plain-http pages: the token made here to replace the link's; `accepted` once the host took it. */
export type WebLinkExchange = { deviceToken: string; accepted?: true }

const ENVIRONMENT_STORAGE_KEY = 'orca.web.runtimeEnvironment.v1'
// Why its own keys, one pair per link: no save of an environment, and no later proposal, can undo an accepted exchange.
const LINK_EXCHANGE_STORAGE_PREFIX = 'orca.web.pairingLinkExchange.'

// Why memory: a session-only pairing's code must not outlive the page (#17399).
let sessionEnvironment: StoredWebRuntimeEnvironment | null = null

export function readStoredWebRuntimeEnvironment(): StoredWebRuntimeEnvironment | null {
  if (sessionEnvironment) {
    return sessionEnvironment
  }
  const raw = window.localStorage.getItem(ENVIRONMENT_STORAGE_KEY)
  if (!raw) {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as StoredWebRuntimeEnvironment
    if (
      !parsed.id ||
      !parsed.name ||
      !Array.isArray(parsed.endpoints) ||
      parsed.endpoints.length === 0
    ) {
      return null
    }
    const compatibleEnvironmentIds = Array.isArray(parsed.compatibleEnvironmentIds)
      ? parsed.compatibleEnvironmentIds.filter(
          (environmentId): environmentId is string => typeof environmentId === 'string'
        )
      : []
    const pairedDeviceId =
      typeof parsed.pairedDeviceId === 'string' && parsed.pairedDeviceId.trim().length > 0
        ? parsed.pairedDeviceId.trim()
        : null
    const hostDescriptor = RuntimeHostDescriptorSchema.safeParse(parsed.hostDescriptor).data
    const {
      compatibleEnvironmentIds: _unvalidatedIds,
      pairedDeviceId: _unvalidatedDeviceId,
      hostDescriptor: _unvalidatedDescriptor,
      ...environment
    } = parsed
    return {
      ...environment,
      ...(pairedDeviceId ? { pairedDeviceId } : {}),
      ...(compatibleEnvironmentIds.length > 0 ? { compatibleEnvironmentIds } : {}),
      ...(hostDescriptor ? { hostDescriptor } : {})
    }
  } catch {
    return null
  }
}

export function saveStoredWebRuntimeEnvironment(environment: StoredWebRuntimeEnvironment): void {
  if (environment.sessionOnly) {
    sessionEnvironment = environment
    // Why: a new session pairing replaces whatever older pairing (and its code) was stored.
    window.localStorage.removeItem(ENVIRONMENT_STORAGE_KEY)
    removeStoredLinkExchanges(null)
    return
  }
  sessionEnvironment = null
  const stored = readStoredWebRuntimeEnvironment()
  // Why: a stale tab must not roll back another tab's re-pair of the same environment.
  if (stored?.id === environment.id && pairingRevision(stored) > pairingRevision(environment)) {
    return
  }
  // Why: a token traded for another link, or for this link before it was cleared, must not outlive that pairing.
  removeStoredLinkExchanges(stored && isSameLink(stored, environment) ? environment : null)
  window.localStorage.setItem(
    ENVIRONMENT_STORAGE_KEY,
    JSON.stringify(keepReplacedTokens(environment, stored, readStoredLinkExchange(environment)))
  )
}

// Stale tabs must retain the token or placeholder another tab stored; only re-pair’s new revision may store a fresh code.
function keepReplacedTokens(
  next: StoredWebRuntimeEnvironment,
  stored: StoredWebRuntimeEnvironment | null,
  exchange: WebLinkExchange | null
): StoredWebRuntimeEnvironment {
  if (exchange?.accepted) {
    // The host retired the link's token, so only the one traded for it may be stored.
    return {
      ...next,
      endpoints: next.endpoints.map((endpoint) => ({
        ...endpoint,
        deviceToken: exchange.deviceToken
      }))
    }
  }
  if (!stored || stored.id !== next.id || pairingRevision(stored) !== pairingRevision(next)) {
    return next
  }
  return {
    ...next,
    endpoints: next.endpoints.map((endpoint) => {
      const storedToken = stored.endpoints.find((entry) => entry.id === endpoint.id)?.deviceToken
      return storedToken?.startsWith(MIGRATED_DEVICE_TOKEN_PREFIX)
        ? { ...endpoint, deviceToken: storedToken }
        : endpoint
    })
  }
}

type LinkIdentity = Pick<StoredWebRuntimeEnvironment, 'pairedDeviceId' | 'endpoints'>

// Why the host's device, not the environment: every tab that opened one link shares its record, whatever it saved.
function linkExchangeKeys(environment: LinkIdentity): { accepted: string; pending: string } | null {
  const hostKey = environment.endpoints[0]?.publicKeyB64
  if (!environment.pairedDeviceId || !hostKey) {
    return null
  }
  const link = `${hostKey}:${environment.pairedDeviceId}`
  return {
    accepted: `${LINK_EXCHANGE_STORAGE_PREFIX}accepted:${link}`,
    pending: `${LINK_EXCHANGE_STORAGE_PREFIX}pending:${link}`
  }
}

function isSameLink(a: LinkIdentity, b: LinkIdentity): boolean {
  const keys = linkExchangeKeys(a)
  return keys !== null && keys.accepted === linkExchangeKeys(b)?.accepted
}

/** What any tab stored for the link this environment was paired with; throws while storage cannot be read. */
export function readStoredLinkExchange(environment: LinkIdentity): WebLinkExchange | null {
  const keys = linkExchangeKeys(environment)
  if (!keys) {
    return null
  }
  const accepted = window.localStorage.getItem(keys.accepted)
  if (accepted) {
    return { deviceToken: accepted, accepted: true }
  }
  const pending = window.localStorage.getItem(keys.pending)
  return pending ? { deviceToken: pending } : null
}

/**
 * Stores nothing unless this link is still the saved pairing: one cleared or replaced in another
 * tab must get no new record. Throws when storage fails or the link names no paired device. Once
 * accepted, the environment stores the new token in place of the link's.
 */
export function saveStoredLinkExchange(environment: LinkIdentity, exchange: WebLinkExchange): void {
  const keys = linkExchangeKeys(environment)
  if (!keys) {
    // Why throw: as with a storage failure, the page stays on a link whose trade it cannot record.
    throw new Error('No paired device to record a traded token under.')
  }
  const stored = readStoredWebRuntimeEnvironment()
  if (!stored || !isSameLink(stored, environment)) {
    return
  }
  if (!exchange.accepted) {
    window.localStorage.setItem(keys.pending, exchange.deviceToken)
    return
  }
  window.localStorage.setItem(keys.accepted, exchange.deviceToken)
  window.localStorage.removeItem(keys.pending)
  // Why read again: another tab may have cleared or replaced the pairing meanwhile; saving the
  // snapshot from before the writes would bring back the used link.
  const current = readStoredWebRuntimeEnvironment()
  if (current && isSameLink(current, environment)) {
    saveStoredWebRuntimeEnvironment(current)
  }
}

/** Removes every link's records except those of `keep`. */
function removeStoredLinkExchanges(keep: LinkIdentity | null): void {
  const kept = keep ? linkExchangeKeys(keep) : null
  for (let index = window.localStorage.length - 1; index >= 0; index -= 1) {
    const key = window.localStorage.key(index)
    if (
      key?.startsWith(LINK_EXCHANGE_STORAGE_PREFIX) &&
      key !== kept?.accepted &&
      key !== kept?.pending
    ) {
      window.localStorage.removeItem(key)
    }
  }
}

// A background reply from an old tab must never select its server again.
// Explicit pairing still uses saveStoredWebRuntimeEnvironment directly.
function persistCurrentPairingUpdate(next: StoredWebRuntimeEnvironment): void {
  const stored = readStoredWebRuntimeEnvironment()
  if (!stored || stored.id !== next.id || pairingRevision(stored) !== pairingRevision(next)) {
    return
  }
  saveStoredWebRuntimeEnvironment(next)
}

function pairingRevision(environment: StoredWebRuntimeEnvironment): number {
  return environment.pairingRevision ?? environment.createdAt
}

export function clearStoredWebRuntimeEnvironment(): void {
  sessionEnvironment = null
  window.localStorage.removeItem(ENVIRONMENT_STORAGE_KEY)
  removeStoredLinkExchanges(null)
}

export function createStoredWebRuntimeEnvironment(args: {
  name: string
  offer: WebPairingOffer
  previousEnvironment?: StoredWebRuntimeEnvironment | null
  connectionDependency?: 'ssh-tunnel'
}): StoredWebRuntimeEnvironment {
  const previous = args.previousEnvironment
  const match = previous
    ? classifyRuntimeHostRePair(
        {
          publicKeys: previous.endpoints.map((endpoint) => endpoint.publicKeyB64),
          pin: previous.hostDescriptor
        },
        args.offer
      )
    : { kind: 'different-host' as const }
  // Why keep the id: it is this server's execution-host identity; a new one strands its sessions (#11574).
  const sameHost = match.kind === 'same-host' ? previous : null
  const id = sameHost?.id ?? `web-${createBrowserUuid()}`
  const now = Date.now()
  const pin = match.kind === 'same-host' ? match.pin : args.offer.hostDescriptor
  const compatibleEnvironmentIds = sameHost?.compatibleEnvironmentIds ?? []
  return {
    id,
    name: args.name.trim() || 'Orca Server',
    createdAt: sameHost?.createdAt ?? now,
    updatedAt: now,
    // Why bump: request fences compare revisions, and the device token they captured is gone.
    ...(sameHost
      ? { pairingRevision: Math.max(now, (sameHost.pairingRevision ?? sameHost.createdAt) + 1) }
      : {}),
    lastUsedAt: null,
    runtimeId: null,
    ...(args.offer.pairedDeviceId ? { pairedDeviceId: args.offer.pairedDeviceId } : {}),
    ...(args.connectionDependency ? { connectionDependency: args.connectionDependency } : {}),
    ...(compatibleEnvironmentIds.length > 0 ? { compatibleEnvironmentIds } : {}),
    ...(pin ? { hostDescriptor: pin } : {}),
    ...(isSessionOnlyBrowser() ? { sessionOnly: true as const } : {}),
    preferredEndpointId: `ws-${id}`,
    endpoints: [
      {
        id: `ws-${id}`,
        kind: 'websocket',
        label: translate('auto.web.web.runtime.environment.07f788de83', 'WebSocket'),
        endpoint: args.offer.endpoint,
        deviceToken: args.offer.deviceToken,
        publicKeyB64: args.offer.publicKeyB64
      }
    ]
  }
}

export function redactStoredWebRuntimeEnvironment(
  environment: StoredWebRuntimeEnvironment
): PublicKnownRuntimeEnvironment {
  const {
    compatibleEnvironmentIds: _compatibleEnvironmentIds,
    hostDescriptor: _hostDescriptor,
    sessionOnly: _sessionOnly,
    ...publicEnvironment
  } = environment
  return {
    ...publicEnvironment,
    endpoints: environment.endpoints.map(
      ({ deviceToken: _token, publicKeyB64: _key, ...rest }) => ({
        ...rest
      })
    )
  }
}

export function getPreferredWebRuntimeConnection(
  environment: StoredWebRuntimeEnvironment
): PairedRuntimeConnection {
  const endpoint =
    environment.endpoints.find((entry) => entry.id === environment.preferredEndpointId) ??
    environment.endpoints[0]
  if (!endpoint) {
    throw new Error('No runtime endpoint is stored for this web client.')
  }
  return pairedRuntimeConnectionFromOffer({
    endpoint: endpoint.endpoint,
    deviceToken: endpoint.deviceToken,
    publicKeyB64: endpoint.publicKeyB64,
    pairedDeviceId: environment.pairedDeviceId
  })
}

export function updateStoredEnvironmentRuntimeId(
  environment: StoredWebRuntimeEnvironment,
  runtimeId: string | null,
  pairedDeviceId?: string
): StoredWebRuntimeEnvironment {
  const now = Date.now()
  if (
    runtimeId === environment.runtimeId &&
    (!pairedDeviceId || pairedDeviceId === environment.pairedDeviceId) &&
    environment.lastUsedAt != null &&
    now >= environment.lastUsedAt &&
    now - environment.lastUsedAt < LAST_USED_PERSIST_INTERVAL_MS
  ) {
    return environment
  }
  const next = {
    ...environment,
    runtimeId,
    ...(pairedDeviceId ? { pairedDeviceId } : {}),
    updatedAt: now,
    lastUsedAt: now
  }
  persistCurrentPairingUpdate(next)
  return next
}

export function isMixedContentWebSocket(endpoint: string): boolean {
  return window.location.protocol === 'https:' && endpoint.startsWith('ws://')
}

/** Forget the pairing code once a device key replaced it; the pairing itself is unchanged. */
export function replaceStoredTokenWithDeviceKey(
  environment: StoredWebRuntimeEnvironment,
  deviceId: string
): StoredWebRuntimeEnvironment {
  const next = {
    ...environment,
    endpoints: environment.endpoints.map((endpoint) => ({
      ...endpoint,
      deviceToken: `${MIGRATED_DEVICE_TOKEN_PREFIX}${deviceId}`
    }))
  }
  persistCurrentPairingUpdate(next)
  return next
}

function isSessionOnlyBrowser(): boolean {
  const support = readWebDeviceKeySupport()
  return support === 'session-no-ed25519'
}
