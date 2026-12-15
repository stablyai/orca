import type { DeviceScope } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { MobilePairingConnectionMode } from '../../../../../shared/remote-runtime/pairing/mobile-pairing-connection-mode'
import type { RuntimePairingReach } from '../../../../../shared/remote-runtime/pairing/runtime-pairing-reach'
import type { RelayDeviceBinding } from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import type { RuntimeDeviceGrant } from '../../callers/rpc-method-permission'
import { mintTokenDevice } from './device-credential'
import type { DeviceEntry, PendingOfferOptions, TokenDeviceEntry } from './device-entry'
import { validGrants } from './device-registry-row-validation'
import { DeviceRegistrySightings } from './device-registry-sightings'
import { carryForwardInFlightSightings } from './device-registry-reconcile'
import {
  pendingPairingOffers,
  reusablePairingOffer,
  withoutExpiredUnboundOffers,
  withoutStaleUnreusableUnboundOffers
} from './pairing-offer-expiry'

const MAX_REPLAN_ATTEMPTS = 5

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

  /** `plan` maps current memory to the list to save; re-run whenever another save or an adopted
   *  edit replaces memory mid-write, so a stale plan never overwrites that newer state. */
  protected async saveAsync(
    plan: (current: DeviceEntry[]) => DeviceEntry[]
  ): Promise<DeviceEntry[]> {
    for (let attempt = 1; ; attempt++) {
      this.assertReadable()
      const planGeneration = this.writeGeneration
      const published = await this.saveAsyncAttempt(
        this.devices,
        plan(this.devices),
        planGeneration
      )
      if (published) {
        return published
      }
      if (attempt >= MAX_REPLAN_ATTEMPTS) {
        throw new Error('Device registry kept changing during an async save.')
      }
    }
  }

  private async saveAsyncAttempt(
    before: readonly DeviceEntry[],
    devices: readonly DeviceEntry[],
    planGeneration: number
  ): Promise<DeviceEntry[] | null> {
    const savedDirtyGeneration = this.dirtyGeneration
    const savedRetryEpoch = this.retryEpoch
    let published: DeviceEntry[] | null = null
    await this.writer.writeAsync(before, devices, {
      recordRemovals: true,
      backupCorrupt: this.corruptFilePending,
      onCorruptBackedUp: () => {
        this.corruptFilePending = false
      },
      isValid: () => this.writeGeneration === planGeneration,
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

  protected replaceRowAsync(
    deviceId: string,
    update: (device: DeviceEntry) => DeviceEntry
  ): Promise<boolean> {
    return this.runSerializedForegroundSave(() => this.replaceRowLockedAsync(deviceId, update))
  }

  private async replaceRowLockedAsync(
    deviceId: string,
    update: (device: DeviceEntry) => DeviceEntry
  ): Promise<boolean> {
    if (!this.devices.some((candidate) => candidate.deviceId === deviceId)) {
      return false
    }
    await this.saveAsync((current) => current.map((d) => (d.deviceId === deviceId ? update(d) : d)))
    return this.devices.some((candidate) => candidate.deviceId === deviceId)
  }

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

  private async persistNewOfferAsync(
    retain: (current: DeviceEntry[]) => DeviceEntry[],
    name: string,
    scope: DeviceScope,
    pairingReach: RuntimePairingReach,
    grants: readonly RuntimeDeviceGrant[],
    options: PendingOfferOptions
  ): Promise<TokenDeviceEntry> {
    const entry = mintTokenDevice(name, scope, pairingReach, grants, options)
    await this.saveAsync((current) => [...retain(current), entry])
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
      const prune = (current: DeviceEntry[]): DeviceEntry[] =>
        withoutExpiredUnboundOffers(current, this.seenDeviceIds)
      if (prune(this.devices) !== this.devices) {
        await this.saveAsync(prune).catch((e) =>
          console.error('[runtime] Failed to prune expired pairing offers:', e)
        )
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
          ? (await this.replaceRowLockedAsync(existing.deviceId, () => ({
              ...existing,
              pairingReach: 'network'
            })))
            ? { ...existing, pairingReach: 'network' as const }
            : null
          : existing
        return (
          offered ??
          this.persistNewOfferAsync(
            (current) => current,
            name,
            scope,
            pairingReach,
            grants,
            options
          )
        )
      }
      const retain = (current: DeviceEntry[]): DeviceEntry[] =>
        withoutStaleUnreusableUnboundOffers(
          current,
          scope,
          this.seenDeviceIds,
          validGrants(grants, scope) ?? [],
          options.offerTtlMs,
          options.createdByDeviceId,
          (device) => this.sessionTokens.has(device.deviceId) || device.token !== undefined
        )
      return this.persistNewOfferAsync(retain, name, scope, pairingReach, grants, options)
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
      // Re-listed per attempt: an offer that pairs mid-write is no longer pending and survives.
      const retain = (current: DeviceEntry[]): DeviceEntry[] => {
        const pending = new Set<string>(
          pendingPairingOffers(current, scope, this.seenDeviceIds)
            .filter(
              (d) =>
                options.createdByDeviceId === undefined ||
                d.createdByDeviceId === options.createdByDeviceId
            )
            .map((d) => d.deviceId)
        )
        this.dropSessionTokens(pending)
        return current.filter((d) => !pending.has(d.deviceId))
      }
      return this.persistNewOfferAsync(retain, name, scope, pairingReach, grants, options)
    })
  }

  removeDeviceAsync(deviceId: string): Promise<boolean> {
    return this.removeDevicesAsync(new Set([deviceId]))
  }

  removeDevicesAsync(deviceIds: ReadonlySet<string>): Promise<boolean> {
    return this.runSerializedForegroundSave(async () => {
      this.dropSessionTokens(deviceIds)
      if (!this.devices.some((device) => deviceIds.has(device.deviceId))) {
        return false
      }
      await this.saveAsync((current) => current.filter((device) => !deviceIds.has(device.deviceId)))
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
      ? this.replaceRowAsync(deviceId, (d) => ({ ...d, mobilePairingConnectionMode: mode }))
      : Promise.resolve(false)
  }
}
