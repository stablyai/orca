import type {
  RelayDeviceBinding,
  RelayRevokeOutboxItem
} from '../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import {
  isPairedMobileDevice,
  isSupersededMobileTokenRow,
  type DeviceEntry,
  type DeviceOrcaAccount,
  type PairedDeviceTypist
} from './pairing/device-entry'
import { AccountPhoneSessions } from './pairing/account-phone-sessions'
import type { PairedDevicesChange } from './pairing/device-registry-store'
import type { DeviceSelfRpcContext } from '../core'
import { isDirectlyPairedPhone, pairedDeviceTypistOf } from './pairing/paired-device-typist'
import { botShareGivenName } from '../../../../shared/bots/bot-home-of'
import { viewerDeviceOfView } from '../../../bots/team-share/teammate-view-caller'
import type {
  DelegatedPhone,
  DelegatedMobileDeviceSyncResult
} from '../../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import type {
  PairingListDevicesResult,
  PairingRevokeDeviceResult
} from '../../../../shared/remote-runtime/pairing/pairing-device-admin-contract'
import { RuntimeRpcRequestAdmission } from './runtime-rpc-request-admission'
import { droppedDelegatedPhones, mayMintDelegatedDevices } from './pairing/delegated-mobile-devices'
import { hostsRuntimeChildren } from './pairing/wsl-orcad-runtime-children'
import { settleRemovedPairedClient } from '../../orchestration/federation/client-asks/client-ask-queue'
import { sharedHostPhoneGrants } from '../../../ipc/runtime-environments/requests/runtime-environment-shared-hosts'
import { forgetPairedDeviceBrowserTabs } from '../../browser/client-pages/client-hosted-browser-tab-records'
import { forgetDesktopBrowserBridgeDevice } from '../../desktop-browser-bridge/desktop-browser-bridge-routing-state'

// Why: below dispatch so a caller-bound RPC context can revoke and mint mobile devices.
export class RuntimeRpcMobileDevices extends RuntimeRpcRequestAdmission {
  private onPushUnregisterQueued?: () => void
  private relayPhonesChangeQueued = false
  protected readonly accountPhones = new AccountPhoneSessions({
    phoneOf: (deviceId) => this.deviceRegistry?.getDevice(deviceId)?.accountPhone,
    closeSockets: (ended) => this.mobileSocketWiring?.closeSockets(ended),
    access: () => this.runtime.phoneAccess,
    check: (phone, token) => this.runtime.phoneAccess?.renew(phone, token),
    devices: () => this.deviceRegistry?.listDevices() ?? [],
    revoke: (device) => this.revokeDevicesNow([device])
  })

  protected listPairingDevices(): PairingListDevicesResult {
    const devices = this.readPairingDevices()
    return {
      devices: devices
        // Like Settings, include unused runtime links because their bearers already grant access.
        .filter(
          (device) =>
            (device.scope === 'runtime' && device.parentDeviceId === undefined) ||
            (isPairedMobileDevice(device) && !isSupersededMobileTokenRow(device, devices))
        )
        .sort((a, b) => b.pairedAt - a.pairedAt)
        .map(({ deviceId, name, scope, pairedAt, lastSeenAt, accountPhone }) => ({
          deviceId,
          name,
          scope,
          pairedAt,
          lastSeenAt: lastSeenAt > 0 ? lastSeenAt : null,
          ...(accountPhone ? { signedIn: true } : {})
        }))
    }
  }

  protected revokePairingDevice(deviceId: string): PairingRevokeDeviceResult {
    const device = this.readPairingDevices().find((d) => d.deviceId === deviceId)
    const revoked = device && this.accountPhones.remove(device).revoked
    return { status: revoked ? 'revoked' : device ? 'cleanup_failed' : 'not_found' }
  }

  protected readPairingDevices(): readonly DeviceEntry[] {
    const registry = this.deviceRegistry
    if (!registry?.isReadable()) {
      throw new Error('The server could not read its saved pairings.')
    }
    return registry.listDevices({ fresh: true })
  }

  /** `stillSignedIn`: gone from this computer, but Orca has yet to sign the phone out. */
  async revokeMobileDevice(deviceId: string): Promise<{ revoked: boolean; stillSignedIn?: true }> {
    const device = this.deviceRegistry?.getDevice(deviceId)
    if (device?.scope !== 'mobile') {
      return { revoked: false }
    }
    const { revoked, signedOut } = this.accountPhones.remove(device)
    return { revoked, ...((await signedOut) === false ? { stillSignedIn: true } : {}) }
  }

  /** Every removal counts, a cascade or a disk edit too, so relayed servers drop that phone. */
  protected override announcePairedDevicesChanged(change?: PairedDevicesChange): void {
    if (!change?.labelOnly) {
      this.queueRelayPhonesChanged()
    }
    this.onPairedDevicesChanged?.()
  }

  // Deferred until the registry has taken the saved list.
  protected queueRelayPhonesChanged(): void {
    if (!this.relayPhonesChangeQueued) {
      this.relayPhonesChangeQueued = true
      queueMicrotask(() => {
        this.relayPhonesChangeQueued = false
        this.mobileDesktopRelay?.phonesChanged()
      })
    }
  }

  revokeRuntimeAccess(deviceId: string): boolean {
    const device = this.deviceRegistry?.getDevice(deviceId)
    return device?.scope === 'runtime' && this.revokeDevicesNow([device])
  }

  protected revokeDevicesNow(roots: readonly DeviceEntry[]): boolean {
    const registry = this.deviceRegistry
    if (!registry || roots.length === 0) {
      return registry !== null
    }
    const allDevices = registry.listDevices({ fresh: true })
    const childrenByDeviceId = new Map<string, DeviceEntry[]>()
    for (const device of allDevices) {
      for (const parent of [device.parentDeviceId, device.forkedFrom, device.createdByDeviceId]) {
        if (parent !== undefined) {
          const children = childrenByDeviceId.get(parent)
          if (children) {
            children.push(device)
          } else {
            childrenByDeviceId.set(parent, [device])
          }
        }
      }
    }
    const plan: DeviceEntry[] = []
    const revokedIds = new Set<string>()
    const remaining = [...roots]
    const expandRevocations = (): void => {
      for (let index = 0; index < remaining.length; index++) {
        const device = remaining[index]
        if (!revokedIds.has(device.deviceId)) {
          revokedIds.add(device.deviceId)
          plan.push(device)
          for (const child of childrenByDeviceId.get(device.deviceId) ?? []) {
            remaining.push(child)
          }
        }
      }
    }
    expandRevocations()
    // Hidden mobile bearer anchors have no separate UI row; revoking their last fork cleans up the anchor, Relay binding, and push registration.
    for (const device of allDevices) {
      if (
        !revokedIds.has(device.deviceId) &&
        isSupersededMobileTokenRow(device, allDevices) &&
        allDevices
          .filter(
            (candidate) =>
              candidate.scope === 'mobile' &&
              candidate.credentialKind === 'device-key' &&
              candidate.ephemeral !== true &&
              candidate.forkedFrom === device.deviceId
          )
          .every((fork) => revokedIds.has(fork.deviceId))
      ) {
        remaining.push(device)
        expandRevocations()
      }
    }
    // Keep cleanup facts in the registry if the Relay outbox cannot accept the revoke.
    for (const device of plan) {
      // Any device Relay admits (a phone, or a computer paired over Relay) loses its credential there.
      if (device.relayBinding && !this.queueRelayDeviceRevoke(device.relayBinding)) {
        return false
      }
      if (device.scope === 'mobile') {
        const { deviceId } = device
        this.queuePushUnregister(deviceId, device.pushRegistration?.registrationId)
        // Its keys to agents shared with this computer's account end on their hosts too.
        void sharedHostPhoneGrants().then((phones) => phones?.forgetPhone(deviceId))
      }
    }
    registry.removeDevices(revokedIds)
    for (const deviceId of revokedIds) {
      this.mobileSocketWiring?.terminateDeviceConnections(deviceId)
    }
    for (const device of plan) {
      const { deviceId } = device
      if (device.scope === 'mobile' || device.relayBinding) {
        this.mobileRelayPairingProvider?.onDemandStateChanged?.()
      }
      this.runtime.forgetClientNavigationState(deviceId)
      if (device.scope === 'runtime') {
        // Asks this Orca's agents sent that computer under this pairing will not be answered.
        settleRemovedPairedClient(this.runtime, device)
        forgetPairedDeviceBrowserTabs(this.runtime, deviceId)
        forgetDesktopBrowserBridgeDevice(this.runtime, deviceId)
      }
    }
    return true
  }

  /** What a paired device is called: its row's name, or for a teammate's device (which has no row
   *  here) the teammate's name. */
  pairedDeviceName(deviceId: string): string | null {
    // A teammate's view of another's workspace is named as the device it runs beside.
    const device = viewerDeviceOfView(deviceId) ?? deviceId
    const share = this.botShareDevices?.get(device)
    return share
      ? nameOfTypist(this.pairedDeviceTypist(device))
      : (this.deviceRegistry?.getDevice(device)?.name ?? null)
  }
  /** Who typed a paired device's message; see `pairedDeviceTypistOf`. */
  pairedDeviceTypist(
    deviceId: string,
    connectionClaim?: DeviceOrcaAccount | null
  ): PairedDeviceTypist | null {
    // A shared agent's teammate (their desktop or its phone) types as the account the share names,
    // in another teammate's workspace too.
    const teammate = this.botShareDevices?.get(viewerDeviceOfView(deviceId) ?? deviceId)
    if (teammate) {
      const bot = this.runtime.bots.list().find((entry) => entry.id === teammate.botId)
      return { id: teammate.accountId, name: botShareGivenName(bot ?? {}, teammate.accountId) }
    }
    const registry = this.deviceRegistry
    const lookup = (id: string) => registry?.getDevice(id) ?? null
    if (
      registry &&
      isDirectlyPairedPhone(deviceId, lookup, (id) => this.botShareDevices?.get(id) !== undefined)
    ) {
      return { own: true }
    }
    return registry
      ? pairedDeviceTypistOf(deviceId, lookup, connectionClaim ?? null, (ownerId, instance) =>
          this.declaredDesktopClients.accountOfInstance(ownerId, instance)
        )
      : null
  }

  /** A desktop socket's account claim: on its row (Slack naming) and the socket (who typed what). */
  protected desktopAccountSelf(
    device: Pick<DeviceEntry, 'deviceId' | 'scope'>,
    connectionId: string
  ): Pick<DeviceSelfRpcContext, 'declareOrcaAccount' | 'orcaAccount' | 'clientInstanceId'> {
    return {
      declareOrcaAccount: (account, clientInstanceId) => {
        this.deviceRegistry?.setOrcaAccount(device.deviceId, account)
        if (device.scope === 'runtime') {
          this.declaredDesktopClients.declareAccount(connectionId, {
            deviceId: device.deviceId,
            account,
            ...(clientInstanceId ? { clientInstanceId } : {})
          })
        }
      },
      orcaAccount: () => this.declaredDesktopClients.accountOf(connectionId),
      clientInstanceId: () => this.declaredDesktopClients.instanceOf(connectionId)
    }
  }

  /** Make the syncing installation's phones under `parentDeviceId` exactly `phones`; dropped ones are
   *  fully revoked. Several desktops can share one row, so another installation's phones stay. */
  protected syncDelegatedMobileDevices(
    parentDeviceId: string,
    phones: readonly DelegatedPhone[],
    caller: { connectionId?: string; clientInstanceId?: string } = {}
  ): DelegatedMobileDeviceSyncResult {
    // The declaration is fire-and-forget, so an older desktop's first sync may arrive before it.
    const originClientInstanceId =
      caller.clientInstanceId ??
      (caller.connectionId === undefined
        ? undefined
        : this.declaredDesktopClients.instanceOf(caller.connectionId))
    const registry = this.deviceRegistry
    const parent = registry?.getDevice(parentDeviceId)
    if (!registry || !parent || !mayMintDelegatedDevices(parent)) {
      throw new Error('delegated_device_parent_unavailable')
    }
    // Runtime children only on a desktop's own WSL orcad; elsewhere they are dropped, never minted.
    const wanted = hostsRuntimeChildren() ? phones : phones.filter((p) => p.scope !== 'runtime')
    const dropped = droppedDelegatedPhones(
      registry.listDevices(),
      parentDeviceId,
      wanted,
      originClientInstanceId
    )
    if (!this.revokeDevicesNow(dropped)) {
      throw new Error('delegated_device_revoke_failed')
    }

    let devices = registry.upsertDelegatedMobileDevices(parent, wanted, originClientInstanceId)
    // A child removed on disk meanwhile is dropped by the save; one rerun mints it fresh.
    if (devices.length < wanted.length) {
      const current = registry.getDevice(parentDeviceId)
      if (!current || !mayMintDelegatedDevices(current)) {
        throw new Error('delegated_device_parent_unavailable')
      }
      devices = registry.upsertDelegatedMobileDevices(current, wanted, originClientInstanceId)
    }
    return {
      devices: devices.map((device) => ({
        phoneKey: device.phoneKey,
        deviceId: device.deviceId,
        token: device.token
      }))
    }
  }

  /** Best-effort: a failed enqueue must never block the revoke the user asked for. */
  protected queuePushUnregister(deviceId: string, registrationId: string | undefined): void {
    if (!registrationId) {
      return
    }
    try {
      this.pushUnregisterOutbox.enqueue({ registrationId, deviceId })
      this.onPushUnregisterQueued?.()
    } catch (error) {
      console.error('[runtime] Failed to persist a push token cleanup:', error)
    }
  }

  setOnPushUnregisterQueued(callback: (() => void) | null): void {
    this.onPushUnregisterQueued = callback ?? undefined
  }

  protected queueRelayDeviceRevoke(binding: RelayDeviceBinding): boolean {
    let item: RelayRevokeOutboxItem
    try {
      item = this.relayRevokeOutbox.enqueue(binding)
    } catch (error) {
      console.error('[runtime] Failed to persist Relay device cleanup:', error)
      return false
    }
    try {
      this.mobileRelayPairingProvider?.onDeviceRevokeQueued(item)
    } catch (error) {
      console.warn('[runtime] Failed to notify Relay cleanup worker:', error)
    }
    return true
  }
}

function nameOfTypist(typist: PairedDeviceTypist | null): string | null {
  return typist && !typist.own ? typist.name : null
}
