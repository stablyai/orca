import type {
  RelayDeviceBinding,
  RelayRevokeOutboxItem
} from '../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { DeviceEntry, DeviceOrcaAccount, PairedDeviceTypist } from './pairing/device-entry'
import type { BotShareDevice, BotShareDeviceStore } from './pairing/bot-share-device-store'
import type { DeviceSelfRpcContext } from '../core'
import { pairedDeviceTypistOf } from './pairing/paired-device-typist'
import { botSharePersonName } from '../../../../shared/bots/bot-home-of'
import { botShareCallerScopeOf, callerScopeOf } from './pairing/device-principal'
import { viewerDeviceOfView } from '../../../bots/team-share/teammate-view-caller'
import type {
  DelegatedPhone,
  DelegatedMobileDeviceSyncResult
} from '../../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { RuntimeRpcRequestAdmission } from './runtime-rpc-request-admission'
import { droppedDelegatedPhones } from './pairing/delegated-mobile-devices'
import { settleRemovedPairedClient } from '../../orchestration/federation/client-asks/client-ask-queue'
import { sharedHostPhoneGrants } from '../../../ipc/runtime-environments/requests/runtime-environment-shared-hosts'

// Why: below dispatch so a caller-bound RPC context can revoke and mint mobile devices.
export class RuntimeRpcMobileDevices extends RuntimeRpcRequestAdmission {
  private onPushUnregisterQueued?: () => void
  private relayPhonesChangeQueued = false

  async revokeMobileDevice(deviceId: string): Promise<boolean> {
    const device = this.deviceRegistry?.getDevice(deviceId)
    return device?.scope === 'mobile' && this.revokeDevicesNow([device])
  }

  /** Every removal counts, a cascade or a disk edit too, so relayed servers drop that phone. */
  protected override announcePairedDevicesChanged(): void {
    this.queueRelayPhonesChanged()
    this.onPairedDevicesChanged?.()
  }

  // Deferred, so a save has taken the saved list, and once per cascade of saves.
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

  /** Ends a shared bot's teammate devices (one teammate's with `accountId`), each with the phones
   *  provisioned under it: Relay credential queued for revoke, row removed, sockets closed now. */
  async revokeBotShareDevices(botId: string, accountId?: string): Promise<boolean> {
    const store = this.botShareDevices
    const ended = store
      ? await this.endBotShareDevices(
          store,
          store
            .list()
            .filter(
              (device) =>
                device.botId === botId &&
                (accountId === undefined || device.accountId === accountId)
            )
        )
      : false
    return ended
  }

  /** Ends the phone `deviceId` its teammate's computer `parentDeviceId` asked for, and no other. */
  async revokeBotSharePhone(parentDeviceId: string, deviceId: string): Promise<boolean> {
    const store = this.botShareDevices
    const phone = store?.get(deviceId)
    return store && phone?.parentDeviceId === parentDeviceId
      ? await this.endBotShareDevices(store, [phone])
      : false
  }

  private async endBotShareDevices(
    store: BotShareDeviceStore,
    roots: readonly BotShareDevice[]
  ): Promise<boolean> {
    const plan = store.withChildren(roots)
    try {
      for (const device of plan) {
        // Keep the row until its Relay cleanup is durable, so a retry finds it again.
        if (device.relayBinding && !this.queueRelayDeviceRevoke(device.relayBinding)) {
          return false
        }
        if (!(await this.queuePhoneCredentialRemoval(device))) {
          return false
        }
        await store.remove(device.deviceId)
        this.runtime.forgetClientNavigationState(device.deviceId)
        if (device.scope === 'runtime') {
          // As a removed paired computer, but its askers are told nothing new.
          settleRemovedPairedClient(this.runtime, { deviceId: device.deviceId, name: null })
        }
      }
      return true
    } finally {
      // A row kept for a retry still loses its live sockets now.
      for (const device of plan) {
        this.mobileSocketWiring?.terminateDeviceConnections(device.deviceId)
      }
      if (plan.length > 0) {
        this.mobileRelayPairingProvider?.onDemandStateChanged?.()
      }
    }
  }

  private revokeDevicesNow(roots: readonly DeviceEntry[]): boolean {
    const registry = this.deviceRegistry
    if (!registry) {
      return false
    }
    // Saves adopt disk deletions, so capture every descendant's cleanup facts before the first write.
    const paired = registry.listDevices()
    const plan: DeviceEntry[] = []
    const visited = new Set<string>()
    const visit = (device: DeviceEntry): void => {
      if (visited.has(device.deviceId)) {
        return
      }
      visited.add(device.deviceId)
      for (const child of paired) {
        if (
          child.parentDeviceId === device.deviceId ||
          child.forkedFrom === device.deviceId ||
          child.createdByDeviceId === device.deviceId
        ) {
          visit(child)
        }
      }
      plan.push(device)
    }
    roots.forEach(visit)
    for (const device of plan) {
      const { deviceId } = device
      // Keep ancestors until child cleanup is durable so retry can rediscover them.
      // Any device Relay admits (a phone, or a computer paired over Relay) loses its credential there.
      if (device.relayBinding && !this.queueRelayDeviceRevoke(device.relayBinding)) {
        return false
      }
      if (device.scope === 'mobile') {
        this.queuePushUnregister(deviceId, device.pushRegistration?.registrationId)
        // Its keys to agents shared with this computer's account end on their hosts too.
        void sharedHostPhoneGrants().then((phones) => phones?.forgetPhone(deviceId))
      }
      registry.removeDevice(deviceId)
      if (device.scope === 'mobile' || device.relayBinding) {
        this.mobileRelayPairingProvider?.onDemandStateChanged?.()
      }
      this.runtime.forgetClientNavigationState(deviceId)
      if (device.scope === 'runtime') {
        // Asks this Orca's agents sent that computer under this pairing will not be answered.
        settleRemovedPairedClient(this.runtime, device)
      }
      this.mobileSocketWiring?.terminateDeviceConnections(deviceId)
    }
    return true
  }

  /** See `BotShareDevices.isOwnerDevice`. Share devices live in their own store, never this registry. */
  isOwnerDevice(deviceId: string): boolean {
    const device = this.deviceRegistry?.getDevice(deviceId)
    return device ? callerScopeOf(device).kind !== 'bot-share' : false
  }

  /** See `BotShareDevices.teammateOfDevice`: the scope admission stamps, read for a device id. */
  teammateOfDevice(deviceId: string): { botId: string; accountId: string } | null {
    const share = this.botShareDevices?.get(deviceId)
    const device = share ? null : this.deviceRegistry?.getDevice(deviceId)
    const scope = share ? botShareCallerScopeOf(share, undefined) : device && callerScopeOf(device)
    return scope?.kind === 'bot-share' ? { botId: scope.botId, accountId: scope.accountId } : null
  }

  /** What a paired device is called: its row's name, or for a teammate's device (which has no row
   *  here) the teammate's name. */
  pairedDeviceName(deviceId: string): string | null {
    // A teammate's view of another's workspace is named as the device it runs beside.
    const device = viewerDeviceOfView(deviceId) ?? deviceId
    const share = this.botShareDevices?.get(device)
    return share
      ? (this.pairedDeviceTypist(device)?.name ?? null)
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
      return { id: teammate.accountId, name: botSharePersonName(bot ?? {}, teammate.accountId) }
    }
    const registry = this.deviceRegistry
    return registry
      ? pairedDeviceTypistOf(
          deviceId,
          (id) => registry.getDevice(id),
          connectionClaim ?? null,
          (ownerId, instance) => this.declaredDesktopClients.accountOfInstance(ownerId, instance)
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
    if (!registry || parent?.scope !== 'runtime') {
      throw new Error('delegated_device_parent_unavailable')
    }
    const dropped = droppedDelegatedPhones(
      registry.listDevices(),
      parentDeviceId,
      phones,
      originClientInstanceId
    )
    if (!this.revokeDevicesNow(dropped)) {
      throw new Error('delegated_device_revoke_failed')
    }

    let devices = registry.upsertDelegatedMobileDevices(parent, phones, originClientInstanceId)
    // A child removed on disk meanwhile is dropped by the save; one rerun mints it fresh.
    if (devices.length < phones.length) {
      const current = registry.getDevice(parentDeviceId)
      if (current?.scope !== 'runtime') {
        throw new Error('delegated_device_parent_unavailable')
      }
      devices = registry.upsertDelegatedMobileDevices(current, phones, originClientInstanceId)
    }
    return {
      devices: devices.map((device) => ({
        phoneKey: device.phoneKey,
        deviceId: device.deviceId,
        token: device.token
      }))
    }
  }

  /** A phone's share credential leaves Orca Cloud too, retried from its outbox until it does. */
  private async queuePhoneCredentialRemoval(device: BotShareDevice): Promise<boolean> {
    if (!device.shareId) {
      return true
    }
    try {
      await this.phoneCredentialOutbox.remove({
        botId: device.botId,
        shareId: device.shareId,
        deviceId: device.deviceId
      })
      return true
    } catch (error) {
      console.error('[runtime] Failed to persist a phone share credential removal:', error)
      return false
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
