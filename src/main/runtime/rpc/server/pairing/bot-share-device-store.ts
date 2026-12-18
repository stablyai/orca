// Devices of teammates the owner shared one bot with: each signs in with its own device key and reaches
// that bot's chats only. Kept apart from the device registry, which reads an unknown scope as a phone,
// so an older build never sees these rows and refuses them.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  hardenExistingSecureFile,
  isUnreadableError
} from '../../../../../shared/secure-storage/secure-file'
import { writeSecureFileAsync } from '../../../../../shared/secure-storage/secure-file-async-write'
import type { RelayDeviceBinding } from '../../../mobile-cloud-relay/pairing/relay-revoke-outbox'
import { isMissingFileError, quarantineCorruptRegistry } from './device-registry-corruption'
import { BotShareDeviceOperations } from './bot-share-device-operations'
import { sameRelayFamily } from './relay-binding-family'
import { BOT_SHARE_DEVICES_FILENAME } from './mobile-pairing-files'
import {
  BotShareDevicesFile,
  parseRow,
  type BotShareDevice,
  type BotShareGranted,
  type BotShareDeviceLookup,
  type BotShareGrant
} from './bot-share-device-row'
export type {
  BotShareDevice,
  BotShareGranted,
  BotShareDeviceLookup,
  BotShareGrant
} from './bot-share-device-row'

export class BotShareDeviceStore {
  private readonly path: string
  private devices: BotShareDevice[] = []
  /** Never overwrite a file that couldn't be read: that would revoke every share device. */
  private unreadable = false
  /** Rows were refused or the file was corrupt: a missing device may be one of them. */
  private doubtful = false
  /** Rows this build couldn't read, written back as they were: they may be another build's devices. */
  private unparsedRows: unknown[] = []
  private writing: Promise<void> = Promise.resolve()
  readonly operations = new BotShareDeviceOperations(() => this.devices)

  constructor(
    userDataPath: string,
    private readonly granted: BotShareGranted,
    private readonly ownsStore: () => boolean = () => true
  ) {
    this.path = join(userDataPath, BOT_SHARE_DEVICES_FILENAME)
    this.load()
  }

  list(): readonly BotShareDevice[] {
    return this.devices
  }

  get(deviceId: string): BotShareDevice | null {
    return this.devices.find((device) => device.deviceId === deviceId) ?? null
  }

  lookupDeviceKey(deviceId: string): BotShareDeviceLookup {
    if (this.unreadable) {
      return { kind: 'unavailable' }
    }
    const device = this.get(deviceId)
    if (!device) {
      // A client erases its key on unknown, so only a whole read may say so.
      return this.doubtful ? { kind: 'unavailable' } : { kind: 'unknown' }
    }
    return this.signsIn(device) ? { kind: 'found', device } : { kind: 'refused' }
  }

  /** A signed-in socket's row as it is now: gone, or no longer the same grant, refuses it. */
  resolveAuthenticatedPrincipal(deviceId: string, grant: BotShareGrant): BotShareDevice | null {
    const device = this.get(deviceId)
    return device &&
      device.botId === grant.botId &&
      device.accountId === grant.accountId &&
      this.signsIn(device)
      ? device
      : null
  }

  async add(input: Omit<BotShareDevice, 'deviceId' | 'pairedAt'>): Promise<BotShareDevice> {
    return (await this.findOrAdd(() => false, input)).device
  }

  /** The row `match` finds, else a new one from `input` (`added`), in one turn of the write queue,
   *  so concurrent asks for the same device never make two rows. */
  async findOrAdd(
    match: (device: BotShareDevice) => boolean,
    input: Omit<BotShareDevice, 'deviceId' | 'pairedAt'>,
    assertCurrent?: () => void
  ): Promise<{ device: BotShareDevice; added: boolean }> {
    let found: BotShareDevice | undefined
    let added: BotShareDevice | undefined
    await this.save((devices) => {
      found = devices.find(match)
      if (found) {
        return null
      }
      added = { ...input, deviceId: randomUUID(), pairedAt: Date.now() }
      return [...devices, added]
    }, assertCurrent)
    const device = found ?? added
    if (!device) {
      throw new Error('share_device_not_saved')
    }
    return { device, added: added !== undefined }
  }

  /** The devices `roots` names and every phone provisioned under them, children first. */
  withChildren(roots: readonly BotShareDevice[]): BotShareDevice[] {
    const plan: BotShareDevice[] = []
    const visit = (device: BotShareDevice): void => {
      if (plan.includes(device)) {
        return
      }
      this.devices.filter((child) => child.parentDeviceId === device.deviceId).forEach(visit)
      plan.push(device)
    }
    roots.forEach(visit)
    return plan
  }

  async remove(deviceId: string, assertCurrent?: () => void): Promise<void> {
    await this.save(
      (devices) => devices.filter((device) => device.deviceId !== deviceId),
      assertCurrent
    )
  }

  async replaceRelayDevice(
    previous: BotShareDevice,
    binding: RelayDeviceBinding,
    assertCurrent: () => void
  ): Promise<BotShareDevice> {
    const deviceId = binding.relayDeviceId
    const replacement = {
      ...previous,
      deviceId,
      pairedAt: Date.now(),
      relayBinding: binding,
      retiredBinding: previous.relayBinding
    }
    await this.save(
      (devices) => {
        if (!devices.includes(previous) || previous.retiredBinding || this.get(deviceId)) {
          throw new Error('share_offer_unavailable')
        }
        return devices.map((row) => {
          if (row === previous) {
            return replacement
          }
          return row.parentDeviceId === previous.deviceId
            ? { ...row, parentDeviceId: deviceId }
            : row
        })
      },
      () => {
        assertCurrent()
        this.operations.assertWritable(previous)
        for (const child of this.devices) {
          if (child.parentDeviceId === previous.deviceId) {
            this.operations.assertWritable(child)
          }
        }
      }
    )
    return replacement
  }

  async clearRetiredBinding(device: BotShareDevice, assertCurrent: () => void): Promise<void> {
    await this.save(
      (devices) =>
        devices.map((row) => {
          if (row.deviceId !== device.deviceId || row.retiredBinding !== device.retiredBinding) {
            return row
          }
          const { retiredBinding: _retired, ...current } = row
          return current
        }),
      assertCurrent
    )
  }

  async setRelayBinding(
    deviceId: string,
    binding: RelayDeviceBinding,
    assertCurrent?: () => void
  ): Promise<boolean> {
    let bound = false
    await this.save(
      (devices) =>
        devices.map((device) => {
          if (device.deviceId !== deviceId || binding.relayDeviceId !== deviceId) {
            return device
          }
          const previous = device.relayBinding
          if (previous && !sameRelayFamily(previous, binding)) {
            return device
          }
          bound = true
          // A resume installed ahead of a queued invite keeps its standing demand.
          if (
            previous &&
            previous.inviteExpiresAt === undefined &&
            binding.inviteExpiresAt !== undefined
          ) {
            return device
          }
          return { ...device, relayBinding: binding }
        }),
      () => {
        assertCurrent?.()
        const current = this.get(deviceId)
        if (current) {
          this.operations.assertWritable(current)
        }
      }
    )
    return bound
  }

  /** Its parent row is still here and its share still on the bot's list: a removed teammate's
   *  leftover row (a revoke that failed or raced an accept) refuses every frame and reconnect. */
  private signsIn(device: BotShareDevice): boolean {
    return (
      (device.parentDeviceId === undefined || this.get(device.parentDeviceId) !== null) &&
      this.granted(device)
    )
  }

  private load(): void {
    try {
      hardenExistingSecureFile(this.path)
      const file = BotShareDevicesFile.safeParse(JSON.parse(readFileSync(this.path, 'utf-8')))
      if (!file.success) {
        throw new Error('Share device file has an unknown shape')
      }
      this.devices = []
      for (const row of file.data.devices) {
        const parsed = parseRow(row)
        if (parsed) {
          this.devices.push(parsed)
        } else {
          this.unparsedRows.push(row)
        }
      }
      if (this.unparsedRows.length > 0) {
        this.doubtful = true
        console.error('[runtime] Refused unreadable share device rows')
      }
    } catch (error) {
      if (isMissingFileError(error)) {
        return
      }
      this.unreadable = isUnreadableError(error)
      this.doubtful = true
      console.error('[runtime] Failed to read share devices:', error)
      if (!this.unreadable) {
        this.setAsideCorruptFile()
      }
    }
  }

  /** Set aside, never overwritten, so it can still be recovered by hand. */
  private setAsideCorruptFile(): void {
    try {
      quarantineCorruptRegistry(this.path)
    } catch (error) {
      // Left in place, it must not be written over: it is read again on the next start.
      this.unreadable = true
      console.error('[runtime] Failed to set aside unreadable share devices:', error)
    }
  }

  // Durable before memory takes it, so a failed write can't revoke or grant only until restart. One
  // write at a time, each from the rows as the last one left them.
  // `update` answers null to leave the file as it is.
  private save(
    update: (devices: readonly BotShareDevice[]) => BotShareDevice[] | null,
    assertCurrent?: () => void
  ): Promise<void> {
    const shouldPublish = (): boolean => {
      assertCurrent?.()
      if (!this.ownsStore()) {
        throw new Error('share_offer_unavailable')
      }
      return true
    }
    const write = this.writing.then(async () => {
      shouldPublish()
      if (this.unreadable) {
        throw new Error(`Cannot read ${this.path}; refusing to overwrite it.`)
      }
      const next = update(this.devices)
      if (!next) {
        return
      }
      const devices = [...next, ...this.unparsedRows]
      await writeSecureFileAsync(this.path, JSON.stringify({ v: 1, devices }, null, 2), {
        durable: true,
        shouldPublish,
        onPublished: () => {
          this.devices = next
        }
      })
    })
    this.writing = write.catch(() => {})
    return write
  }
}
