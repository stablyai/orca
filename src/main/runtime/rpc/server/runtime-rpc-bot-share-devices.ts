import type { BotShareDevice, BotShareDeviceStore } from './pairing/bot-share-device-store'
import { botShareCallerScopeOf, callerScopeOf } from './pairing/device-principal'
import { settleRemovedPairedClient } from '../../orchestration/federation/client-asks/client-ask-queue'
import { RuntimeRpcMobileDevices } from './runtime-rpc-mobile-devices'

// A shared agent's teammate devices: their own store, ended with the phones provisioned under them.
export class RuntimeRpcBotShareDevices extends RuntimeRpcMobileDevices {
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
        if (device.retiredBinding && !(await this.retireBotShareBinding(device))) {
          return false
        }
        // Keep the row until its Relay cleanup is durable, so a retry finds it again.
        if (
          device.relayBinding &&
          !(await this.queueRelayDeviceRevokeWithRetry(device.relayBinding))
        ) {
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
    const device = this.registryActive && this.deviceRegistry?.getDevice(deviceId)
    return device ? callerScopeOf(device).kind !== 'bot-share' : false
  }

  /** See `BotShareDevices.teammateOfDevice`: the scope admission stamps, read for a device id. */
  teammateOfDevice(deviceId: string): { botId: string; accountId: string } | null {
    const share = this.botShareDevices?.get(deviceId)
    const device = share ? null : this.deviceRegistry?.getDevice(deviceId)
    const scope = share ? botShareCallerScopeOf(share, undefined) : device && callerScopeOf(device)
    return scope?.kind === 'bot-share' ? { botId: scope.botId, accountId: scope.accountId } : null
  }

  protected async retireBotShareBinding(device: BotShareDevice): Promise<boolean> {
    const binding = device.retiredBinding
    if (!binding) {
      return true
    }
    this.mobileSocketWiring?.terminateDeviceConnections(binding.relayDeviceId)
    return (
      (await this.queueRelayDeviceRevokeWithRetry(binding)) &&
      this.queuePhoneCredentialRemoval({ ...device, deviceId: binding.relayDeviceId })
    )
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
