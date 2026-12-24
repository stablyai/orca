import type { BotShareDevice, BotShareDeviceStore } from './pairing/bot-share-device-store'
import { botShareCallerScopeOf, callerScopeOf } from './pairing/device-principal'
import { settleRemovedPairedClient } from '../../orchestration/federation/client-asks/client-ask-queue'
import { AccountPhoneSessions } from './pairing/account-phone-sessions'
import { RuntimeRpcMobileDevices } from './runtime-rpc-mobile-devices'
import { scopeCloudRelayPairings } from './pairing/cloud-relay-pairing-scope'

// A shared agent's teammate devices: their own store, ended with the phones provisioned under them.
export class RuntimeRpcBotShareDevices extends RuntimeRpcMobileDevices {
  /** Teammates' phones that accepted with their own sign-in. */
  protected readonly teammatePhones = new AccountPhoneSessions<BotShareDevice>({
    phoneOf: (deviceId) => this.botShareDevices?.get(deviceId)?.accountPhone,
    closeSockets: (ended) => this.mobileSocketWiring?.closeSockets(ended),
    // Never the owner's phone list: it would email the owner of a phone that opened their computer.
    access: () => null,
    check: (phone, token) => this.runtime.phoneAccess?.teammates.check(phone, token),
    devices: () => this.botShareDevices?.list() ?? [],
    revoke: (device) => {
      // One that fails stays cut off, and each register asks again.
      void (this.botShareDevices && this.endBotShareDevices(this.botShareDevices, [device]))?.catch(
        (error: unknown) => console.warn('[phone-access] could not remove a phone', error)
      )
      return true
    }
  })

  /** Retires phones paired through the previous cloud server's relay before a server switch. */
  async revokeCloudRelayPairings(director: string | null): Promise<void> {
    this.mobilePairingOfferGeneration += 1
    await this.mobileRelayPairingOfferQueue
    const phones = scopeCloudRelayPairings(this.deviceRegistry, this.relayRevokeOutbox, director)
    if (!this.revokeDevicesNow(phones)) {
      throw new Error('relay_pairing_cleanup_failed')
    }
    this.mobileDesktopRelay?.phonesChanged()
  }

  endTeammatePhones(sessionIds: readonly string[]): void {
    this.teammatePhones.end(sessionIds)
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
}
