import type { DeviceScope } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { MobilePairingConnectionMode } from '../../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { RuntimePairingReach } from '../../../../../shared/remote-runtime/pairing/runtime-pairing-reach'
import type { RelayDeviceBinding } from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { RuntimeDeviceGrant } from '../../callers/rpc-method-permission'
import { mintTokenDevice } from './device-credential'
import type { DeviceEntry, PendingOfferOptions, TokenDeviceEntry } from './device-entry'
import { validGrants } from './device-registry-row-validation'
import { DeviceRegistrySightings } from './device-registry-sightings'
import { carryForwardInFlightSightings } from './device-registry-store-helpers'
import {
  reusablePairingOffer,
  withoutExpiredUnboundOffers,
  withoutStaleUnreusableUnboundOffers
} from './pairing-offer-expiry'

/** Async foreground mutators that offload disk staging and fsync off the serving thread. */
export class DeviceRegistryAsync extends DeviceRegistrySightings {
  private foregroundSaveChain: Promise<void> = Promise.resolve()

  protected runSerializedForegroundSave<T>(work: () => Promise<T>): Promise<T> {
    const result = this.foregroundSaveChain.then(work, work)
    this.foregroundSaveChain = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  protected async saveAsync(
    devices: readonly DeviceEntry[],
    before: readonly DeviceEntry[] = this.devices
  ): Promise<DeviceEntry[]> {
    this.assertReadable()
    const savedDirtyGeneration = this.dirtyGeneration
    const savedRetryEpoch = this.retryEpoch
    let published: DeviceEntry[] = []
    await this.writer.writeAsync(before, devices, {
      recordRemovals: true,
      backupCorrupt: this.corruptFilePending,
      onCorruptBackedUp: () => {
        this.corruptFilePending = false
      },
      isValid: () => true,
      onPublished: (written) => {
        this.writeGeneration++
        const nextMemory =
          this.dirtyGeneration > savedDirtyGeneration
            ? carryForwardInFlightSightings(written, this.devices)
            : written
        if (savedDirtyGeneration > this.persistedGeneration) {
          this.persistedGeneration = savedDirtyGeneration
        }
        this.pruneSessionTokens(nextMemory)
        this.recordPublishedAt(written, Date.now())
        if (this.dirtyGeneration <= this.persistedGeneration) {
          this.cancelPendingLastSeenFlush()
        }
        if (savedRetryEpoch === this.retryEpoch) {
          this.deferredRetryPending = false
        }
        this.devices = nextMemory
        published = nextMemory
        this.publishPairedDevicesChange(nextMemory)
      }
    })
    return published
  }

  protected async replaceRowAsync(
    deviceId: string,
    update: (device: DeviceEntry) => DeviceEntry
  ): Promise<boolean> {
    return this.runSerializedForegroundSave(async () => {
      const index = this.devices.findIndex((candidate) => candidate.deviceId === deviceId)
      if (index === -1) {
        return false
      }
      const nextDevices = this.devices.map((device, candidateIndex) =>
        candidateIndex === index ? update(device) : device
      )
      await this.saveAsync(nextDevices)
      return this.devices.some((candidate) => candidate.deviceId === deviceId)
    })
  }

  /** The offer re-advertisement under `offerTtlMs` would reuse (only when its token is still in memory). */
  getPendingDevice(
    scope: DeviceScope = 'mobile',
    offerTtlMs?: number,
    grants: readonly RuntimeDeviceGrant[] = [],
    createdByDeviceId?: string
  ): TokenDeviceEntry | null {
    this.adoptExternalEdits({ fresh: true })
    return reusablePairingOffer(
      this.pendingOffersWithSessionTokens(this.listPendingDevices(scope)),
      validGrants(grants, scope) ?? [],
      offerTtlMs,
      createdByDeviceId
    )
  }

  private async createAndPersistDeviceAsync(
    existingDevices: DeviceEntry[],
    name: string,
    scope: DeviceScope,
    pairingReach: RuntimePairingReach,
    grants: readonly RuntimeDeviceGrant[],
    options: PendingOfferOptions
  ): Promise<TokenDeviceEntry> {
    const entry = mintTokenDevice(name, scope, pairingReach, grants, options)
    await this.saveAsync([...existingDevices, entry])
    this.sessionTokens.set(entry.deviceId, entry.token)
    return { ...(this.getDevice(entry.deviceId) ?? entry), token: entry.token }
  }

  getOrCreatePendingDeviceAsync(
    name: string,
    scope: DeviceScope = 'mobile',
    pairingReach: RuntimePairingReach = 'network',
    grants: readonly RuntimeDeviceGrant[] = [],
    options: PendingOfferOptions = {}
  ): Promise<TokenDeviceEntry> {
    return this.runSerializedForegroundSave(async () => {
      this.adoptExternalEdits({ fresh: true })
      const live = withoutExpiredUnboundOffers(this.devices, this.seenDeviceIds)
      if (live !== this.devices) {
        try {
          await this.saveAsync(live)
        } catch (error) {
          console.error('[runtime] Failed to prune expired pairing offers:', error)
        }
      }
      const existing = this.getPendingDevice(
        scope,
        options.offerTtlMs,
        grants,
        options.createdByDeviceId
      )
      if (existing) {
        const widen = pairingReach === 'network' && existing.pairingReach !== 'network'
        const offered = widen
          ? (await this.replaceRowAsync(existing.deviceId, () => ({
              ...existing,
              pairingReach: 'network'
            })))
            ? { ...existing, pairingReach: 'network' as const }
            : null
          : existing
        return (
          offered ??
          this.createAndPersistDeviceAsync(this.devices, name, scope, pairingReach, grants, options)
        )
      }
      const retained = withoutStaleUnreusableUnboundOffers(
        this.devices,
        scope,
        this.seenDeviceIds,
        validGrants(grants, scope) ?? [],
        options.offerTtlMs,
        options.createdByDeviceId,
        (device) => this.sessionTokens.has(device.deviceId) || device.token !== undefined
      )
      return this.createAndPersistDeviceAsync(retained, name, scope, pairingReach, grants, options)
    })
  }

  rotatePendingDeviceAsync(
    name: string,
    scope: DeviceScope = 'mobile',
    pairingReach: RuntimePairingReach = 'network',
    grants: readonly RuntimeDeviceGrant[] = [],
    options: PendingOfferOptions = {}
  ): Promise<TokenDeviceEntry> {
    return this.runSerializedForegroundSave(() => {
      const pending = new Set<DeviceEntry>(
        this.listPendingDevices(scope, options.createdByDeviceId)
      )
      this.dropSessionTokens([...pending].map((d) => d.deviceId))
      const retained = this.devices.filter((d) => !pending.has(d))
      return this.createAndPersistDeviceAsync(retained, name, scope, pairingReach, grants, options)
    })
  }

  removeDeviceAsync(deviceId: string): Promise<boolean> {
    return this.removeDevicesAsync(new Set([deviceId]))
  }

  removeDevicesAsync(deviceIds: ReadonlySet<string>): Promise<boolean> {
    return this.runSerializedForegroundSave(async () => {
      this.dropSessionTokens(deviceIds)
      const nextDevices = this.devices.filter((device) => !deviceIds.has(device.deviceId))
      if (nextDevices.length === this.devices.length) {
        return false
      }
      await this.saveAsync(nextDevices)
      return true
    })
  }

  setRelayBindingAsync(deviceId: string, binding: RelayDeviceBinding): Promise<boolean> {
    return binding.relayDeviceId === deviceId
      ? this.replaceRowAsync(deviceId, (device) => ({ ...device, relayBinding: binding }))
      : Promise.resolve(false)
  }

  setMobilePairingConnectionModeAsync(
    deviceId: string,
    mode: MobilePairingConnectionMode
  ): Promise<boolean> {
    return this.getDevice(deviceId)?.scope === 'mobile'
      ? this.replaceRowAsync(deviceId, (device) => ({
          ...device,
          mobilePairingConnectionMode: mode
        }))
      : Promise.resolve(false)
  }
}
