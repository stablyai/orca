import type { DeviceScope } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { MobilePairingConnectionMode } from '../../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { MobilePushRegistration } from '../../../../../shared/notifications/mobile-push-contract'
import type { RuntimePairingReach } from '../../../../../shared/remote-runtime/pairing/runtime-pairing-reach'
import type { RelayDeviceBinding } from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { RuntimeDeviceGrant } from '../../callers/rpc-method-permission'
import type { NetworkSourceClass } from '../../transports/websocket/source-admission/network-source-class'
import { createPairingTokenMatcher, hasDeviceTokenCredential } from './device-token-hash'

export type DeviceOrcaAccount = { id: string; name: string; computer?: string }

/** Who typed a device's messages: the account claim, its computer, and the relayed phone if any. */
export type PairedDeviceTypist = DeviceOrcaAccount & { phone?: string }

export type PairedDeviceAccountLookup = (
  pairedDeviceId: string,
  connectionClaim?: DeviceOrcaAccount | null
) => PairedDeviceTypist | null

/** The sign-in a phone opened this computer with, as its pass proved it. */
export type AccountPhone = { accountId: string; sessionId: string; phoneKey: string }

export type DeviceEntry = {
  deviceId: string
  name: string
  // Legacy plaintext bearer read from older orca-devices.json files; never written back to disk.
  token?: string
  // SHA-256 hex digest of the bearer token; keyed rows have neither token nor tokenHash.
  tokenHash?: string
  scope: DeviceScope
  pairedAt: number
  lastSeenAt: number
  // Where its latest direct (non-Relay) connection came from; absent until one after this field shipped.
  lastSourceClass?: NetworkSourceClass
  relayBinding?: RelayDeviceBinding
  mobilePairingConnectionMode?: MobilePairingConnectionMode
  // STA-2370: local-only grants prove no off-host reach for listener binding.
  pairingReach?: RuntimePairingReach
  // Persist push across desktop restart; older registries have none.
  pushRegistration?: MobilePushRegistration
  // True once a forked mobile row stored its own push registration; stops repeated opt-outs from clearing a distinct-token anchor.
  hasRegisteredOwnPush?: true
  // Relayed phones lose access with their parent desktop grant.
  parentDeviceId?: string
  // The Orca account a paired desktop says it is signed in to (a plain claim, set on each connect);
  // names who typed its messages in a bot's Slack thread. A relayed phone reads its parent's.
  orcaAccount?: DeviceOrcaAccount
  phoneKey?: string
  // Grant only at pairing; absent on older rows means no administrative powers.
  grants?: RuntimeDeviceGrant[]
  // Credential changes invalidate bound sockets; absent revision is 0.
  credentialRevision?: number
  // Preserve orchestration ownership across credential change; absent defaults to sha256(token).
  callerFingerprint?: string
  // Absent means bearer row; device-key rows require this public key's proof.
  credentialKind?: 'device-key'
  devicePublicKeyB64?: string
  // The token row this installation migrated from; that row stays for its other holders.
  forkedFrom?: string
  // True once a forked device key's first sign-in retired this row's single-use bearer token.
  bearerRetired?: true
  // Session-only browser key (memory only); the row is dropped on host restart and after idling.
  ephemeral?: true
  // A relayed web client's runtime child: a browser caller, as an Origin or `ephemeral` makes one.
  delegatedBrowser?: true
  // A never-seen offer stops authenticating here; absent (older rows, headless offers) never expires.
  offerExpiresAt?: number
  // Last sign-in used the older E2EE framing (set then; a v2 sign-in clears it). Local-only notice data.
  legacyE2EEAuthAt?: number
  // Minted as a pairing offer by a host that can exchange it; clients that never exchange keep using it.
  ticket?: true
  // Legacy plaintext exchange token; newer builds persist exchangeTokenHash only.
  exchangeToken?: string
  exchangeTokenHash?: string
  // First sign-in with a ticket; exchange is offered only shortly after it.
  ticketFirstSeenAt?: number
  // A plain-http browser re-registers a session-only key from this link on each page load.
  servesSessionBrowsers?: true
  // Minted by `orca pair` in a terminal this paired client opened; revoking that client revokes this.
  createdByDeviceId?: string
  // A phone's desktop installation (the one relaying it, or whose terminal minted its offer), whose
  // current account claim names its messages; a shared parent row's last claim may be another's.
  originClientInstanceId?: string
  // Set, it is let in only while its pass counts (account-phone-sessions.ts); a QR phone has none.
  accountPhone?: AccountPhone
}

export type PendingOfferOptions = {
  // Desktop UI only; absent keeps headless offers valid until scanned.
  offerTtlMs?: number
  createdByDeviceId?: string
  // For one phone that asked: never reused, rotated or counted beside the QR on screen.
  accountPhone?: AccountPhone
  // Caller-chosen id so Relay invites can mint before any pending row touches orca-devices.json.
  deviceId?: string
}

export type TokenDeviceEntry = DeviceEntry & { token: string }

export type DeviceKeyLookup =
  | { kind: 'found'; device: DeviceEntry & { devicePublicKeyB64: string } }
  | { kind: 'unknown' }
  // An unusable key is not revocation evidence.
  | { kind: 'not-keyed' }
  | { kind: 'refused' }
  | { kind: 'unavailable' }

// Never-scanned QR tokens are not paired devices.
export function isPairedMobileDevice(device: DeviceEntry): boolean {
  return device.scope === 'mobile' && device.lastSeenAt > 0
}

// Never-scanned offers and same-computer pairings are not remote clients (#74772).
export function isPairedRemoteClientDevice(device: DeviceEntry): boolean {
  return device.lastSeenAt > 0 && device.pairingReach !== 'this-computer'
}

// Hide a mobile bearer anchor once one or more persistent mobile key forks replace it.
export function isSupersededMobileTokenRow(
  device: DeviceEntry,
  devices: readonly DeviceEntry[]
): boolean {
  return (
    device.scope === 'mobile' &&
    device.credentialKind === undefined &&
    devices.some(
      (candidate) =>
        candidate.scope === 'mobile' &&
        candidate.credentialKind === 'device-key' &&
        candidate.ephemeral !== true &&
        candidate.forkedFrom === device.deviceId
    )
  )
}

// Only unscanned token rows are rotatable pairing offers; keyed rows never are.
export function isPendingTokenRow(device: DeviceEntry): boolean {
  return (
    device.lastSeenAt === 0 &&
    hasDeviceTokenCredential(device) &&
    device.credentialKind === undefined
  )
}

export function isExpiredPairingOffer(device: DeviceEntry, now: number): boolean {
  return (
    device.lastSeenAt === 0 && device.offerExpiresAt !== undefined && device.offerExpiresAt <= now
  )
}

export function sameGrants(entry: DeviceEntry, grants: readonly RuntimeDeviceGrant[]): boolean {
  const current = entry.grants ?? []
  return current.length === grants.length && current.every((grant) => grants.includes(grant))
}

// Clients erase keys on unknown; reserve that verdict for readable absence.
export function lookupDeviceKeyRow(
  device: DeviceEntry | null,
  devices: readonly DeviceEntry[]
): DeviceKeyLookup {
  if (!device) {
    return { kind: 'unknown' }
  }
  if (device.credentialKind !== 'device-key' || !device.devicePublicKeyB64) {
    return { kind: 'not-keyed' }
  }
  return withPairedParent(device, devices)
    ? { kind: 'found', device: { ...device, devicePublicKeyB64: device.devicePublicKeyB64 } }
    : { kind: 'refused' }
}

export type AuthenticatedPrincipalBinding = {
  deviceId: string
  credentialRevision: number
  deviceToken?: string
}

export function isStillAuthenticated(
  device: DeviceEntry,
  principal: AuthenticatedPrincipalBinding
): boolean {
  if ((device.credentialRevision ?? 0) !== principal.credentialRevision) {
    return false
  }
  if (principal.deviceToken === undefined) {
    // A keyed socket cannot survive replacement by a bearer row.
    return device.credentialKind === 'device-key'
  }
  const matcher = createPairingTokenMatcher(principal.deviceToken)
  // Signed in with the replacement while retiring the pairing token failed to persist.
  return matcher.matchesDevice(device) || matcher.matchesExchange(device)
}

// Forks and delegated phones lose authority with any ancestor pairing.
function withPairedParent(
  device: DeviceEntry,
  devices: readonly DeviceEntry[],
  ancestors = new Set<string>()
): DeviceEntry | null {
  if (ancestors.has(device.deviceId)) {
    return null
  }
  ancestors.add(device.deviceId)
  const paired = [device.parentDeviceId, device.forkedFrom].every((parentId) => {
    if (parentId === undefined) {
      return true
    }
    const parent = devices.find((candidate) => candidate.deviceId === parentId)
    return parent !== undefined && withPairedParent(parent, devices, ancestors) !== null
  })
  ancestors.delete(device.deviceId)
  return paired ? device : null
}

export function findTokenDevice(
  devices: readonly DeviceEntry[],
  token: string,
  // Sightings whose persist failed still count, or a connected client would be locked out.
  seen: ReadonlySet<string> = new Set(),
  now = Date.now()
): DeviceEntry | null {
  if (!token) {
    return null
  }
  const matcher = createPairingTokenMatcher(token)
  const device = devices.find(
    (d) =>
      d.credentialKind === undefined && (matcher.matchesDevice(d) || matcher.matchesExchange(d))
  )
  if (!device || (isExpiredPairingOffer(device, now) && !seen.has(device.deviceId))) {
    return null
  }
  return withPairedParent(device, devices)
}

export function findPrincipalDevice(
  devices: readonly DeviceEntry[],
  principal: AuthenticatedPrincipalBinding
): DeviceEntry | null {
  const device = devices.find((d) => d.deviceId === principal.deviceId)
  return device && isStillAuthenticated(device, principal)
    ? withPairedParent(device, devices)
    : null
}

export function mobilePairingConnectionModeOf(
  device: DeviceEntry | null
): MobilePairingConnectionMode | null {
  if (device?.scope !== 'mobile') {
    return null
  }
  // Legacy pairings used automatic direct-first Relay fallback.
  return device.mobilePairingConnectionMode === 'local-only' ? 'local-only' : 'automatic'
}

export function withPushRegistration(
  device: DeviceEntry,
  registration: MobilePushRegistration | null
): DeviceEntry {
  const { pushRegistration: _dropped, ...rest } = device
  return registration
    ? {
        ...rest,
        pushRegistration: registration,
        ...(device.forkedFrom !== undefined ? { hasRegisteredOwnPush: true as const } : {})
      }
    : rest
}

/** Updates `byId` in place for single-row changes; returns a fresh map only on load or bulk replace. */
export function syncDeviceIndex(
  byId: Map<string, DeviceEntry>,
  prev: readonly DeviceEntry[],
  next: readonly DeviceEntry[]
): Map<string, DeviceEntry> {
  const delta = next.length - prev.length
  const sameTail = (ai: number, bi: number, n: number): boolean => {
    for (let k = 0; k < n; k++) {
      if (prev[ai + k] !== next[bi + k]) {
        return false
      }
    }
    return true
  }
  let i = 0
  for (const min = Math.min(prev.length, next.length); i < min && prev[i] === next[i]; i++) {
    // Advance past unchanged leading rows.
  }
  if (delta === 0) {
    if (i === prev.length) {
      return byId
    }
    if (prev[i].deviceId === next[i].deviceId && sameTail(i + 1, i + 1, prev.length - i - 1)) {
      if (byId.get(prev[i].deviceId) === prev[i]) {
        byId.set(next[i].deviceId, next[i])
      }
      return byId
    }
  } else if (byId.size === prev.length && Math.abs(delta) === 1) {
    if (delta === 1 && !byId.has(next[i].deviceId) && sameTail(i, i + 1, prev.length - i)) {
      byId.set(next[i].deviceId, next[i])
      return byId
    }
    if (delta === -1 && sameTail(i + 1, i, next.length - i)) {
      byId.delete(prev[i].deviceId)
      return byId
    }
  }
  const fresh = new Map<string, DeviceEntry>()
  for (let k = next.length - 1; k >= 0; k--) {
    fresh.set(next[k].deviceId, next[k])
  }
  return fresh
}
