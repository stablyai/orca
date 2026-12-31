// Per-device revocable tokens isolate compromises; persist with hardened metadata-style permissions.
import { planDeviceKeyFork } from './device-key-fork'
import {
  isExchangeSignIn,
  planForkedTicketRetirement,
  planTicketExchange,
  promoteExchangedTicket
} from './pairing-ticket-exchange'
import { planIdleEphemeralPrune } from './ephemeral-device-rows'
import { DeviceRegistryOffers } from './device-registry-offers'
import { DeviceRegistrySightings } from './device-registry-sightings'
import { DeviceRegistryStore } from './device-registry-store'
import { DeviceSessionTokens } from './device-session-tokens'
import { DeviceSightingFlush } from './device-sighting-flush'
import { matchesDeviceToken } from './device-token-hash'
import { PairedDeviceNotices, type PairedDevicesChange } from './paired-device-notices'
import { UnsavedDeviceChanges } from './unsaved-device-changes'
import type { RelayDeviceBinding } from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { MobilePairingConnectionMode } from '../../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { DelegatedPhone } from '../../../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import {
  planDelegatedMobileDevices,
  type DelegatedMobileDeviceEntry
} from './delegated-mobile-devices'
import { sameOrcaAccount } from './paired-device-typist'
import {
  hasPairedAncestors,
  mobilePairingConnectionModeOf,
  findPrincipalDevice,
  findTokenDevice,
  type AuthenticatedPrincipalBinding,
  lookupDeviceKeyRow,
  type DeviceEntry,
  type DeviceOrcaAccount,
  type DeviceKeyLookup,
  withPushRegistration
} from './device-entry'
import { readDeviceRegistryFileAsync } from './device-registry-file-read'

export type WebhookDeviceAuthStatus = 'authorized' | 'revoked' | 'indeterminate'
export type WebhookDeviceAuthSnapshot = {
  statusFor: (deviceId: string) => WebhookDeviceAuthStatus
}
import type { MobilePushRegistration } from '../../../../../shared/notifications/mobile-push-contract'

type Store = DeviceRegistryStore
type Offers = DeviceRegistryOffers
type Sightings = DeviceRegistrySightings

/** The devices paired with this host: who may sign in, what each may do, and what is known about it. */
export class DeviceRegistry {
  private readonly sessionTokens = new DeviceSessionTokens()
  private readonly notices = new PairedDeviceNotices()
  private readonly store: DeviceRegistryStore
  private readonly flush: DeviceSightingFlush
  private readonly sightings: DeviceRegistrySightings
  private readonly offers: DeviceRegistryOffers

  constructor(userDataPath: string) {
    const { sessionTokens, notices } = this
    const unsaved = new UnsavedDeviceChanges()
    this.store = new DeviceRegistryStore(userDataPath, sessionTokens, unsaved, notices)
    this.flush = new DeviceSightingFlush(this.store, unsaved)
    this.sightings = new DeviceRegistrySightings(
      this.store,
      sessionTokens,
      unsaved,
      this.flush,
      notices
    )
    this.offers = new DeviceRegistryOffers(this.store, sessionTokens, this.sightings)
  }

  isReadable: Store['isReadable'] = (...args) => this.store.isReadable(...args)
  provesAbsence: Store['provesAbsence'] = (...args) => this.store.provesAbsence(...args)
  getDevice: Store['getDevice'] = (...args) => this.store.getDevice(...args)

  /** Synchronous in-memory webhook authorization verdict using the exact same disk evidence as async reads. */
  peekWebhookDeviceStatus(deviceId: string): WebhookDeviceAuthStatus {
    if (!this.store.isWebhookDiskReadable()) {
      return 'indeterminate'
    }
    return evaluateWebhookDeviceStatus(deviceId, this.store.devices, this.store.provesAbsence())
  }

  /** Async, fail-closed webhook authorization snapshot that observes disk removals, grant reductions and hot corruption without blocking the event loop. */
  async readWebhookAuthSnapshotAsync(): Promise<WebhookDeviceAuthSnapshot> {
    if (!this.store.isReadable()) {
      return { statusFor: () => 'indeterminate' }
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const versionBefore = this.store.getObservationVersion()
      const disk = await readDeviceRegistryFileAsync(this.store.getPath())
      // Check intervening observations BEFORE adopting either valid or corrupt async results.
      if (this.store.getObservationVersion() !== versionBefore) {
        continue
      }
      this.store.adoptExternalDiskRead(disk)
      if (disk.unreadable || disk.corruptFilePending || disk.lostRows) {
        return { statusFor: () => 'indeterminate' }
      }
      const provesAbsence = this.store.provesAbsence() && !disk.doubtful
      const devices = [...this.store.devices]
      return {
        statusFor: (deviceId: string): WebhookDeviceAuthStatus =>
          evaluateWebhookDeviceStatus(deviceId, devices, provesAbsence)
      }
    }
    return { statusFor: () => 'indeterminate' }
  }

  /** Fires when a save, label refresh, or adopted external edit changes a listed phone or runtime grant. */
  setOnPairedDevicesChanged(listener: ((change: PairedDevicesChange) => void) | null): void {
    this.notices.setListener(listener)
  }

  // Pairing offers
  addDevice: Offers['addDevice'] = (...args) => this.offers.addDevice(...args)
  getOrCreatePendingDevice: Offers['getOrCreatePendingDevice'] = (...args) =>
    this.offers.getOrCreatePendingDevice(...args)
  rotatePendingDevice: Offers['rotatePendingDevice'] = (...args) =>
    this.offers.rotatePendingDevice(...args)
  getPendingDevice: Offers['getPendingDevice'] = (...args) => this.offers.getPendingDevice(...args)
  listPendingDevices: Offers['listPendingDevices'] = (...args) =>
    this.offers.listPendingDevices(...args)
  listExpiredPairingOffers: Offers['listExpiredPairingOffers'] = (...args) =>
    this.offers.listExpiredPairingOffers(...args)

  // Sightings
  updateLastSeen: Sightings['updateLastSeen'] = (...args) => this.sightings.updateLastSeen(...args)
  updateLastSeenDeferred: Sightings['updateLastSeenDeferred'] = (...args) =>
    this.sightings.updateLastSeenDeferred(...args)
  refreshMobileDeviceLabel: Sightings['refreshMobileDeviceLabel'] = (...args) =>
    this.sightings.refreshMobileDeviceLabel(...args)

  flushPendingLastSeen(): void {
    this.flush.flushNow()
  }

  /** Plaintext token for an unscanned offer or delegated child created in this process. */
  getSessionToken(deviceId: string): string | undefined {
    const device = this.getDevice(deviceId)
    return device ? (this.sessionTokens.get(deviceId) ?? device.token) : undefined
  }

  matchesDeviceToken(deviceId: string, token: string): boolean {
    const device = this.getDevice(deviceId)
    return device !== null && matchesDeviceToken(device, token)
  }

  /** Create-or-return one mobile child per phoneKey under `parent`, in `phones` order. */
  upsertDelegatedMobileDevices(
    parent: DeviceEntry,
    phones: readonly DelegatedPhone[],
    origin?: string
  ): DelegatedMobileDeviceEntry[] {
    // Plan over the file as it is: an unchanged child removed on disk would skip the save's merge.
    this.store.adoptExternalEdits({ fresh: true })
    const plan = planDelegatedMobileDevices(
      this.store.devices,
      parent,
      phones,
      origin,
      Date.now(),
      this.sessionTokens
    )
    if (plan.nextDevices !== this.store.devices) {
      this.store.save(plan.nextDevices)
    }
    // A child the file had already lost is dropped by the save: never hand out its token.
    return plan.entries.filter((entry) => {
      const kept = this.getDevice(entry.deviceId) !== null
      if (kept) {
        this.sessionTokens.keep(entry.deviceId, entry.token)
      } else {
        this.sessionTokens.drop([entry.deviceId])
      }
      return kept
    })
  }

  removeDevice(deviceId: string): boolean {
    return this.removeDevices(new Set([deviceId]))
  }

  removeDevices(deviceIds: ReadonlySet<string>): boolean {
    this.sessionTokens.drop(deviceIds)
    const nextDevices = this.store.devices.filter((device) => !deviceIds.has(device.deviceId))
    if (nextDevices.length === this.store.devices.length) {
      return false
    }
    this.store.save(nextDevices)
    return true
  }

  setRelayBinding(deviceId: string, binding: RelayDeviceBinding): boolean {
    return (
      binding.relayDeviceId === deviceId &&
      this.store.replaceRow(deviceId, (device) => ({ ...device, relayBinding: binding }))
    )
  }

  setPushRegistration(deviceId: string, registration: MobilePushRegistration | null): boolean {
    return (
      this.getDevice(deviceId)?.scope === 'mobile' &&
      this.store.replaceRow(deviceId, (device) => withPushRegistration(device, registration))
    )
  }

  /** A paired desktop's claimed Orca account; null forgets it (signed out). */
  setOrcaAccount(deviceId: string, account: DeviceOrcaAccount | null): boolean {
    const current = this.getDevice(deviceId)
    if (current?.scope !== 'runtime') {
      return false
    }
    if (sameOrcaAccount(current.orcaAccount, account)) {
      return true
    }
    return this.store.replaceRow(deviceId, (device) => {
      const { orcaAccount: _dropped, ...rest } = device
      return account ? { ...rest, orcaAccount: account } : rest
    })
  }

  setOriginClientInstance(deviceId: string, originClientInstanceId: string): boolean {
    return this.store.replaceRow(deviceId, (device) => ({ ...device, originClientInstanceId }))
  }

  setMobilePairingConnectionMode(deviceId: string, mode: MobilePairingConnectionMode): boolean {
    return (
      this.getDevice(deviceId)?.scope === 'mobile' &&
      this.store.replaceRow(deviceId, (device) => ({
        ...device,
        mobilePairingConnectionMode: mode
      }))
    )
  }

  getMobilePairingConnectionMode(deviceId: string): MobilePairingConnectionMode | null {
    return mobilePairingConnectionModeOf(this.getDevice(deviceId))
  }

  listDevices(options: { fresh?: boolean } = {}): readonly DeviceEntry[] {
    if (options.fresh) {
      this.store.adoptExternalEdits({ fresh: true })
    }
    return this.store.devices
  }

  validateToken(token: string): DeviceEntry | null {
    this.store.adoptExternalEdits()
    const device = findTokenDevice(this.store.devices, token, this.sightings.seenDeviceIds)
    return device && isExchangeSignIn(device, token) ? this.retirePairingToken(device) : device
  }

  /** Durable before the reply, so a client that stores the replacement can always sign in with it. */
  exchangePairingTicket(deviceId: string, presentedToken: string, exchangeToken: string): void {
    this.store.adoptExternalEdits()
    const next = planTicketExchange(this.store.devices, deviceId, presentedToken, exchangeToken)
    this.store.save(next, { durable: true })
  }

  /** After an authenticated key sign-in; a failed write is retried on the next one. */
  retireForkedTicket(signedInDeviceId: string): void {
    const next = planForkedTicketRetirement(this.store.devices, signedInDeviceId)
    if (next) {
      this.store.saveOrLog(
        { durable: true },
        'retire a pairing code a browser replaced',
        this.store.devices,
        next
      )
    }
  }

  /** First sign-in with the replacement; a failed write keeps both tokens and retries next sign-in. */
  private retirePairingToken(device: DeviceEntry): DeviceEntry {
    const promoted = promoteExchangedTicket(device)
    try {
      this.store.save(
        this.store.devices.map((d) => (d === device ? promoted : d)),
        { durable: true }
      )
      return this.getDevice(device.deviceId) ?? promoted
    } catch (error) {
      console.error('[runtime] Failed to retire an exchanged pairing token:', error)
      return {
        ...device,
        tokenHash: promoted.tokenHash,
        callerFingerprint: promoted.callerFingerprint
      }
    }
  }

  // Clients erase keys on unknown; reserve that verdict for readable absence.
  lookupDeviceKey(deviceId: string): DeviceKeyLookup {
    this.store.adoptExternalEdits()
    const lookup = lookupDeviceKeyRow(this.getDevice(deviceId), this.store.devices)
    return lookup.kind === 'unknown' && !this.store.provesAbsence()
      ? { kind: 'unavailable' }
      : lookup
  }

  forkDeviceKey(
    legacyDeviceId: string,
    devicePublicKeyB64: string,
    label: string,
    options: { ephemeral?: boolean } = {}
  ): DeviceEntry {
    const fork = planDeviceKeyFork(
      this.store.devices,
      legacyDeviceId,
      devicePublicKeyB64,
      label,
      Date.now(),
      options
    )
    if (fork.created) {
      // Remembered so the link is never reported as an outdated client once session keys are gone.
      const next = options.ephemeral
        ? fork.nextDevices.map((device) =>
            device.deviceId === legacyDeviceId && device.servesSessionBrowsers !== true
              ? { ...device, servesSessionBrowsers: true as const }
              : device
          )
        : fork.nextDevices
      this.store.save(next, { durable: true })
    }
    return fork.entry
  }

  /** Removal revokes credentials, so pruning must persist durably. */
  pruneIdleEphemeralDevices(now: number, isLive: (deviceId: string) => boolean): string[] {
    const plan = planIdleEphemeralPrune(this.store.devices, now, isLive)
    if (plan.removed.length > 0) {
      this.store.save(plan.nextDevices, { durable: true })
    }
    return plan.removed
  }

  resolveAuthenticatedPrincipal(principal: AuthenticatedPrincipalBinding): DeviceEntry | null {
    this.store.adoptExternalEdits()
    return findPrincipalDevice(this.store.devices, principal)
  }
}

function evaluateWebhookDeviceStatus(
  deviceId: string,
  devices: readonly DeviceEntry[],
  provesAbsence: boolean
): WebhookDeviceAuthStatus {
  const device = devices.find((entry) => entry.deviceId === deviceId) ?? null
  if (
    device &&
    device.scope === 'runtime' &&
    device.grants?.includes('outbound-webhooks') &&
    hasPairedAncestors(device, devices)
  ) {
    return 'authorized'
  }
  return provesAbsence ? 'revoked' : 'indeterminate'
}
