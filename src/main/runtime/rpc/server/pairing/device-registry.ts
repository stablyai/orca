// Per-device revocable tokens isolate compromises; persist with hardened metadata-style permissions.
import { planDeviceKeyFork } from './device-key-fork'
import {
  isExchangeSignIn,
  planForkedTicketRetirement,
  planTicketExchange,
  promoteExchangedTicket
} from './pairing-ticket-exchange'
import { planIdleEphemeralPrune } from './ephemeral-device-rows'
import type { RelayDeviceBinding } from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { MobilePairingConnectionMode } from '../../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { DelegatedPhone } from '../../../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import {
  planDelegatedMobileDevices,
  type DelegatedMobileDeviceEntry
} from './delegated-mobile-devices'
import { sameTopoAccount } from './paired-device-typist'
import {
  mobilePairingConnectionModeOf,
  findPrincipalDevice,
  findTokenDevice,
  type AuthenticatedPrincipalBinding,
  lookupDeviceKeyRow,
  type DeviceEntry,
  type DeviceTopoAccount,
  type DeviceKeyLookup,
  withPushRegistration
} from './device-entry'
import type { MobilePushRegistration } from '../../../../../shared/notifications/mobile-push-contract'
import { readDeviceApprovalPolicy } from './device-approval-policy-store'
import { approvedRow, deniedRow, findPendingApprovalRow } from './device-approval'
import type { RuntimeAccessMode } from '../../../../../shared/remote-runtime/pairing/runtime-access-mode'
import { withRuntimeAccess, withVisibleRepoIds } from './runtime-access-lineage'
import { DeviceRegistryOffers } from './device-registry-offers'

export class DeviceRegistry extends DeviceRegistryOffers {
  constructor(
    userDataPath: string,
    requiresDeviceApproval: () => boolean = () =>
      readDeviceApprovalPolicy(userDataPath).requireApproval
  ) {
    super(userDataPath)
    this.requiresDeviceApproval = requiresDeviceApproval
  }

  /** Durable before the reply: an approval must survive a restart, and so must a denial. */
  decideDeviceApproval(code: string, decision: 'approve' | 'deny', now = Date.now()): DeviceEntry {
    this.adoptExternalEdits({ fresh: true })
    const row = findPendingApprovalRow(this.devices, code, now)
    const decided = decision === 'approve' ? approvedRow(row, now) : deniedRow(row)
    this.devices = this.save(
      this.devices.map((device) => (device === row ? decided : device)),
      { durable: true }
    )
    return this.getDevice(row.deviceId) ?? decided
  }

  /** Create-or-return one mobile child per phoneKey under `parent`, in `phones` order. */
  upsertDelegatedMobileDevices(
    parent: DeviceEntry,
    phones: readonly DelegatedPhone[],
    origin?: string
  ): DelegatedMobileDeviceEntry[] {
    // Plan over the file as it is: an unchanged child removed on disk would skip the save's merge.
    this.adoptExternalEdits({ fresh: true })
    const plan = planDelegatedMobileDevices(
      this.devices,
      parent,
      phones,
      origin,
      Date.now(),
      this.sessionTokens
    )
    if (plan.nextDevices !== this.devices) {
      this.devices = this.save(plan.nextDevices)
    }
    // A child the file had already lost is dropped by the save: never hand out its token.
    return plan.entries.filter((entry) => {
      const kept = this.getDevice(entry.deviceId) !== null
      if (kept) {
        this.sessionTokens.set(entry.deviceId, entry.token)
      } else {
        this.sessionTokens.delete(entry.deviceId)
      }
      return kept
    })
  }

  /** Host-owner change; reaches the link's own installations and the phones it relays. */
  setRuntimeAccess(deviceId: string, access: RuntimeAccessMode): DeviceEntry | null {
    this.adoptExternalEdits({ fresh: true })
    const next = withRuntimeAccess(this.devices, deviceId, access)
    if (!next) {
      return null
    }
    this.devices = this.save(next, { durable: true })
    return this.getDevice(deviceId)
  }

  setVisibleRepoIds(deviceId: string, repoIds: readonly string[] | undefined): boolean {
    this.adoptExternalEdits({ fresh: true })
    const next = withVisibleRepoIds(this.devices, deviceId, repoIds)
    if (!next) {
      return false
    }
    this.devices = this.save(next, { durable: true })
    return true
  }

  removeDevice(deviceId: string): boolean {
    return this.removeDevices(new Set([deviceId]))
  }

  removeDevices(deviceIds: ReadonlySet<string>): boolean {
    this.dropSessionTokens(deviceIds)
    const nextDevices = this.devices.filter((device) => !deviceIds.has(device.deviceId))
    if (nextDevices.length === this.devices.length) {
      return false
    }
    this.devices = this.save(nextDevices)
    return true
  }

  setRelayBinding(deviceId: string, binding: RelayDeviceBinding): boolean {
    return (
      binding.relayDeviceId === deviceId &&
      this.replaceRow(deviceId, (device) => ({ ...device, relayBinding: binding }))
    )
  }

  // A 'runtime' row stores a browser tab's web push subscription the same way a phone's 'mobile'
  // row stores its token; DesktopPushService vets platform-vs-scope eligibility before writing here.
  setPushRegistration(deviceId: string, registration: MobilePushRegistration | null): boolean {
    const scope = this.getDevice(deviceId)?.scope
    return (
      (scope === 'mobile' || scope === 'runtime') &&
      this.replaceRow(deviceId, (device) => withPushRegistration(device, registration))
    )
  }

  /** A paired desktop's claimed Topo account; null forgets it (signed out). */
  setTopoAccount(deviceId: string, account: DeviceTopoAccount | null): boolean {
    const current = this.getDevice(deviceId)
    if (current?.scope !== 'runtime') {
      return false
    }
    if (sameTopoAccount(current.topoAccount, account)) {
      return true
    }
    return this.replaceRow(deviceId, (device) => {
      const { topoAccount: _dropped, ...rest } = device
      return account ? { ...rest, topoAccount: account } : rest
    })
  }

  setOriginClientInstance(deviceId: string, originClientInstanceId: string): boolean {
    return this.replaceRow(deviceId, (device) => ({ ...device, originClientInstanceId }))
  }

  setMobilePairingConnectionMode(deviceId: string, mode: MobilePairingConnectionMode): boolean {
    return (
      this.getDevice(deviceId)?.scope === 'mobile' &&
      this.replaceRow(deviceId, (device) => ({ ...device, mobilePairingConnectionMode: mode }))
    )
  }

  getMobilePairingConnectionMode(deviceId: string): MobilePairingConnectionMode | null {
    return mobilePairingConnectionModeOf(this.getDevice(deviceId))
  }

  listDevices(options: { fresh?: boolean } = {}): readonly DeviceEntry[] {
    if (options.fresh) {
      this.adoptExternalEdits({ fresh: true })
    }
    return this.devices
  }

  validateToken(token: string): DeviceEntry | null {
    this.adoptExternalEdits()
    const device = findTokenDevice(this.devices, token, this.seenDeviceIds)
    return device && isExchangeSignIn(device, token) ? this.retirePairingToken(device) : device
  }

  /** Durable before the reply, so a client that stores the replacement can always sign in with it. */
  exchangePairingTicket(deviceId: string, presentedToken: string, exchangeToken: string): void {
    this.adoptExternalEdits()
    const next = planTicketExchange(this.devices, deviceId, presentedToken, exchangeToken)
    this.devices = this.save(next, { durable: true })
  }

  /** After an authenticated key sign-in; a failed write is retried on the next one. */
  retireForkedTicket(signedInDeviceId: string): void {
    const next = planForkedTicketRetirement(this.devices, signedInDeviceId)
    if (next) {
      this.saveOrLog(
        { durable: true },
        'retire a pairing code a browser replaced',
        this.devices,
        next
      )
    }
  }

  /** First sign-in with the replacement; a failed write keeps both tokens and retries next sign-in. */
  private retirePairingToken(device: DeviceEntry): DeviceEntry {
    const promoted = promoteExchangedTicket(device)
    try {
      this.devices = this.save(
        this.devices.map((d) => (d === device ? promoted : d)),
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
    this.adoptExternalEdits()
    const lookup = lookupDeviceKeyRow(this.getDevice(deviceId), this.devices)
    return lookup.kind === 'unknown' && (this.registryUnreadable || this.registryDoubtful)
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
      this.devices,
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
      this.devices = this.save(next, { durable: true })
    }
    return fork.entry
  }

  /** Removal revokes credentials, so pruning must persist durably. */
  pruneIdleEphemeralDevices(now: number, isLive: (deviceId: string) => boolean): string[] {
    const plan = planIdleEphemeralPrune(this.devices, now, isLive)
    if (plan.removed.length > 0) {
      this.devices = this.save(plan.nextDevices, { durable: true })
    }
    return plan.removed
  }

  resolveAuthenticatedPrincipal(principal: AuthenticatedPrincipalBinding): DeviceEntry | null {
    this.adoptExternalEdits()
    return findPrincipalDevice(this.devices, principal)
  }
}
