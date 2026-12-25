import type { EmulatorBackend, EmulatorDevice } from './backends/emulator-backend'
import { EmulatorError } from './emulator-errors'

/** What to start for a requested device, and every id it goes by (an AVD's name and its serial). */
export type EmulatorAttachTarget = { device: string; ids: readonly string[] }
/** `release` ends the claim once the attach registered its session or failed. */
export type HeldEmulatorDevice = { device: string; release: () => void }

export function deviceInUseError(
  device: string,
  holders: readonly string[],
  advice: string
): EmulatorError {
  const who = holders.length === 1 ? 'another workspace' : 'other workspaces'
  return new EmulatorError(
    'emulator_device_in_use',
    `${device} is in use by ${who} (${holders.join(', ')}). ${advice}`
  )
}

const isPhysical = (device: EmulatorDevice): boolean =>
  device.backend === 'android' && device.detail === 'device'

function deviceIds(device: EmulatorDevice): string[] {
  return device.backend === 'android' && !isPhysical(device)
    ? [device.id, device.name]
    : [device.id]
}

/** Which workspaces are attached to a device, or are attaching it and have no session yet. */
export class EmulatorDeviceOccupancy {
  private readonly attaching = new Map<symbol, { ids: readonly string[]; worktreeId: string }>()

  constructor(
    private readonly deps: {
      attachedTo: (deviceId: string) => string[]
      /** Ends sessions whose device stopped outside Orca. */
      dropGoneSessions: () => Promise<unknown>
      backendForDevice: (device: string) => Promise<EmulatorBackend>
    }
  ) {}

  /** Read the holders right before acting on them: another command may have ended one since. */
  async holdersOf(device: string): Promise<() => string[]> {
    const { ids } = await this.resolve(device)
    return () => this.holders(ids)
  }

  /** Claims a device for an attach; `exclusive` refuses one another workspace has. */
  async holdDevice(
    device: string,
    worktreeId: string,
    exclusive: boolean
  ): Promise<HeldEmulatorDevice> {
    if (exclusive) {
      await this.deps.dropGoneSessions()
    }
    return this.hold(await this.resolve(device), worktreeId, exclusive)
  }

  private async resolve(device: string): Promise<EmulatorAttachTarget> {
    const backend = await this.deps.backendForDevice(device)
    if (backend.resolveAttachTarget) {
      return backend.resolveAttachTarget(device)
    }
    const id = await backend.resolveDeviceId(device)
    return { device: id, ids: [id] }
  }

  private holders(ids: readonly string[], exceptWorktreeId?: string): string[] {
    const attaching = [...this.attaching.values()].filter((claim) =>
      claim.ids.some((id) => ids.includes(id))
    )
    const holders = new Set([
      ...ids.flatMap((id) => this.deps.attachedTo(id)),
      ...attaching.map((claim) => claim.worktreeId)
    ])
    return [...holders].filter((worktreeId) => worktreeId !== exceptWorktreeId)
  }

  // Check and claim stay synchronous, so of two attaches at once only the first gets the device.
  private hold(
    target: EmulatorAttachTarget,
    worktreeId: string,
    exclusive: boolean
  ): HeldEmulatorDevice {
    const others = exclusive ? this.holders(target.ids, worktreeId) : []
    if (others.length > 0) {
      throw deviceInUseError(
        target.device,
        others,
        'Attach a different device, or pass --share to use it together.'
      )
    }
    const claim = Symbol()
    this.attaching.set(claim, { ids: target.ids, worktreeId })
    return { device: target.device, release: () => void this.attaching.delete(claim) }
  }

  /** `preferred` when free, else a free device: running ones first, a connected phone last. */
  async holdFirstFree(
    devices: readonly EmulatorDevice[],
    preferred: EmulatorDevice,
    worktreeId: string
  ): Promise<HeldEmulatorDevice> {
    await this.deps.dropGoneSessions()
    const rank = (device: EmulatorDevice): number =>
      (isPhysical(device) ? 100 : 0) +
      (device.state === 'shutdown' ? 10 : 0) +
      (device.backend === preferred.backend ? 0 : 4) +
      (device.detail === preferred.detail ? 0 : 2) +
      (/iPhone/i.test(device.name) === /iPhone/i.test(preferred.name) ? 0 : 1)
    const others = devices.filter((device) => device.isAvailable && device !== preferred)
    const free = [preferred, ...others.toSorted((a, b) => rank(a) - rank(b))].find(
      (device) => this.holders(deviceIds(device), worktreeId).length === 0
    )
    if (!free) {
      throw new EmulatorError(
        'emulator_device_in_use',
        'Every available device is in use by another workspace. Create another device, or name one and pass --share to use it together.'
      )
    }
    return this.hold({ device: free.id, ids: deviceIds(free) }, worktreeId, true)
  }
}
