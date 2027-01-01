import type { BotShareDevice, BotShareDeviceStore } from './pairing/bot-share-device-store'
import { isPairedMobileDevice } from './pairing/device-entry'
import { callerScopeOf } from './pairing/device-principal'
import type { DeviceRegistry } from './pairing/device-registry'
import type { MobileSocketWiring } from '../mobile/mobile-socket-wiring'
import type { PhoneAccountAccess } from '../../../phone-account-access/phone-account-access'
import { viewerDeviceOfView } from '../../../bots/team-share/teammate-view-caller'
import type { RelayDeviceBinding } from '../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { BotSharePhoneCredential } from '../../../bots/team-share/bot-share-phone-credentials'
import { AccountPhoneSessions } from './pairing/account-phone-sessions'

type TeammateDevicesHost = {
  store: () => BotShareDeviceStore | null
  registry: () => Pick<DeviceRegistry, 'getDevice' | 'lookupDeviceKey'> | null
  sockets: () => Pick<MobileSocketWiring, 'closeSockets' | 'terminateDeviceConnections'> | null
  teammates: () => PhoneAccountAccess['teammates'] | undefined
  /** False when the revoke could not be saved. */
  queueRelayDeviceRevoke: (binding: RelayDeviceBinding) => boolean
  removePhoneCredential: (phone: BotSharePhoneCredential) => Promise<void>
  relayDemandChanged: () => void
  forgetNavigationState: (deviceId: string) => void
  settleRemovedClient: (device: { deviceId: string; name: string | null }) => void
}

// A shared agent's teammate devices: their own store, ended with the phones provisioned under them.
export class TeammateDevices {
  constructor(private readonly host: TeammateDevicesHost) {}

  /** Teammates' phones that accepted with their own sign-in. */
  readonly phones = new AccountPhoneSessions<BotShareDevice>({
    phoneOf: (deviceId) => this.host.store()?.get(deviceId)?.accountPhone,
    closeSockets: (ended) => this.host.sockets()?.closeSockets(ended),
    // Never the owner's phone list: it would email the owner of a phone that opened their computer.
    access: () => null,
    check: (phone, token) => this.host.teammates()?.check(phone, token),
    devices: () => this.host.store()?.list() ?? [],
    revoke: (device) => {
      // One that fails stays cut off, and each register asks again.
      const store = this.host.store()
      void (store && this.endDevices(store, [device]))?.catch((error: unknown) =>
        console.warn('[phone-access] could not remove a phone', error)
      )
      return true
    }
  })

  /** Ends a shared bot's teammate devices (one teammate's with `accountId`), each with the phones
   *  provisioned under it: Relay credential queued for revoke, row removed, sockets closed now. */
  async revoke(botId: string, accountId?: string): Promise<boolean> {
    const store = this.host.store()
    const ended = store
      ? await this.endDevices(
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
  async revokePhone(parentDeviceId: string, deviceId: string): Promise<boolean> {
    const store = this.host.store()
    const phone = store?.get(deviceId)
    return store && phone?.parentDeviceId === parentDeviceId
      ? await this.endDevices(store, [phone])
      : false
  }

  private async endDevices(
    store: BotShareDeviceStore,
    roots: readonly BotShareDevice[]
  ): Promise<boolean> {
    const plan = store.withChildren(roots)
    try {
      for (const device of plan) {
        // Keep the row until its Relay cleanup is durable, so a retry finds it again.
        if (device.relayBinding && !this.host.queueRelayDeviceRevoke(device.relayBinding)) {
          return false
        }
        if (!(await this.queuePhoneCredentialRemoval(device))) {
          return false
        }
        await store.remove(device.deviceId)
        this.host.forgetNavigationState(device.deviceId)
        if (device.scope === 'runtime') {
          // As a removed paired computer, but its askers are told nothing new.
          this.host.settleRemovedClient({ deviceId: device.deviceId, name: null })
        }
      }
      return true
    } finally {
      // A row kept for a retry still loses its live sockets now.
      for (const device of plan) {
        this.host.sockets()?.terminateDeviceConnections(device.deviceId)
      }
      if (plan.length > 0) {
        this.host.relayDemandChanged()
      }
    }
  }

  /** See `BotShareDevices.isOwnerDevice`. Share devices live in their own store, never this registry. */
  isOwnerDevice(deviceId: string): boolean {
    const device = this.host.registry()?.getDevice(deviceId)
    return device ? callerScopeOf(device).kind !== 'bot-share' : false
  }

  /** See `BotShareDevices.isOwnerMobileDevice`. Only owner-paired mobile devices qualify. */
  isOwnerMobileDevice(deviceId: string): boolean {
    const device = this.host.registry()?.getDevice(deviceId)
    return Boolean(
      device &&
      isPairedMobileDevice(device) &&
      callerScopeOf(device).kind !== 'bot-share' &&
      !this.teammateOf(deviceId) &&
      (!device.parentDeviceId || this.isOwnerDevice(device.parentDeviceId))
    )
  }

  /** See `BotShareDevices.isPairingGone`. */
  isPairingGone(deviceId: string): boolean {
    const device = viewerDeviceOfView(deviceId) ?? deviceId
    return (
      this.host.registry()?.lookupDeviceKey(device).kind === 'unknown' &&
      this.host.store()?.lookupDeviceKey(device).kind === 'unknown'
    )
  }

  /** See `BotShareDevices.teammateOfDevice`: the scope admission stamps, read for a device id. */
  teammateOf(deviceId: string): { botId: string; accountId: string } | null {
    const share = this.host.store()?.get(deviceId)
    if (share) {
      return { botId: share.botId, accountId: share.accountId }
    }
    const device = this.host.registry()?.getDevice(deviceId)
    const scope = device && callerScopeOf(device)
    return scope?.kind === 'bot-share' ? { botId: scope.botId, accountId: scope.accountId } : null
  }

  /** A phone's share credential leaves Orca Cloud too, retried from its outbox until it does. */
  private async queuePhoneCredentialRemoval(device: BotShareDevice): Promise<boolean> {
    if (!device.shareId) {
      return true
    }
    try {
      await this.host.removePhoneCredential({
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
}
