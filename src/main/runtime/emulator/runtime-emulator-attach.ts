import type { AndroidGpuMode } from '../../../shared/emulator/emulator-boot-settings'
import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import type { HeldEmulatorDevice } from '../../emulator/emulator-device-occupancy'
import { EmulatorError } from '../../emulator/emulator-errors'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import { resolveDefaultAttachDevice } from '../../emulator/emulator-default-attach-device'
import {
  rememberEmulatorDevice,
  resolveEmulatorOpeningPreference
} from '../../emulator/emulator-opening-preference'
import type { RuntimeEmulatorCommandHost } from './runtime-emulator-commands'
import type { EmulatorTabSplit } from '../../../shared/emulator/emulator-tab-contracts'
import { resolveEmulatorTabSplit, type EmulatorSplitRequest } from './emulator-tabs'
import { assertEmulatorEnabled } from './runtime-emulator-inventory'
import type { EmulatorBackendKind, EmulatorSessionInfo } from '../../emulator/emulator-types'
import {
  getEmulatorOpeningMode,
  type EmulatorSelectionRequired
} from '../../../shared/emulator/emulator-opening-preferences'

export type RuntimeEmulatorAttachParams = {
  device?: string
  /** Renderer for an AVD this attach boots; absent follows the host's setting. */
  gpu?: AndroidGpuMode
  /** Only devices of this backend; a paired desktop shows a server's iOS simulators only. */
  backend?: EmulatorBackendKind
  worktree?: string
  focus?: boolean
  userInitiated?: boolean
  split?: EmulatorSplitRequest
  /** Refuse a device another workspace is attached to or attaching. Needs `worktree`: without it the
   *  holder may be the caller itself. */
  exclusive?: boolean
}
type Result = {
  attached: boolean
  info?: EmulatorSessionInfo
  selectionRequired?: EmulatorSelectionRequired
}

type ListedDevice = Awaited<ReturnType<EmulatorBridge['listAllDevices']>>[number]

/** A device's id, or an Android AVD's name, which Android attaches also accept. */
function namesDevice(item: ListedDevice, device: string): boolean {
  return (
    item.id === device ||
    (item.backend === 'android' &&
      ['avd', 'emulator'].includes(item.detail ?? '') &&
      item.name === device)
  )
}

function otherBackendError(backend: EmulatorBackendKind | undefined): EmulatorError {
  return new EmulatorError(
    'emulator_backend_unsupported',
    `This emulator is ${backend === 'android' ? 'an Android' : 'an iOS'} device, which this window can't show.`
  )
}

export class RuntimeEmulatorAttach {
  private choiceGeneration = 0
  private readonly pendingByWorkspace = new Map<string | undefined, symbol>()
  constructor(
    private readonly host: RuntimeEmulatorCommandHost,
    private readonly requireBridge: () => EmulatorBridge,
    /** `openTab: false` publishes the session to a pane the window already shows, opening and
     *  focusing nothing. */
    private readonly notify: (
      worktreeId: string,
      info: EmulatorSessionInfo,
      focus?: boolean,
      openTab?: boolean,
      split?: EmulatorTabSplit
    ) => void
  ) {}

  /** `showsHostWindow: false`: a caller whose pane is on another person's computer; the host's
   *  window opens and focuses nothing for it, though a pane it already shows still gets the session. */
  async attach(
    params: RuntimeEmulatorAttachParams,
    { showsHostWindow = true }: { showsHostWindow?: boolean } = {}
  ): Promise<Result> {
    let split: EmulatorTabSplit | undefined
    const notify = (worktreeId: string, info: EmulatorSessionInfo, focus?: boolean): void =>
      showsHostWindow
        ? this.notify(worktreeId, info, focus, true, split)
        : this.notify(worktreeId, info, false, false)
    const settings = this.host.getSettings()
    assertEmulatorEnabled(settings)
    if (params.gpu && !params.device?.trim()) {
      throw new EmulatorError(
        'emulator_device_not_found',
        'GPU selection requires an Android AVD name.'
      )
    }
    const ofBackend = (item: { backend?: EmulatorBackendKind }) =>
      !params.backend || item.backend === params.backend
    const choiceGeneration =
      params.userInitiated && params.device ? ++this.choiceGeneration : undefined
    const bridge = this.requireBridge()
    const ticket = params.userInitiated ? Symbol() : undefined
    if (ticket) {
      this.pendingByWorkspace.set(params.worktree, ticket)
    }
    const assertCurrent = () => {
      if (ticket && this.pendingByWorkspace.get(params.worktree) !== ticket) {
        throw new EmulatorError(
          'emulator_attach_superseded',
          'A newer device selection replaced this connection.'
        )
      }
    }
    let held: HeldEmulatorDevice | undefined
    let selectedDevice: ListedDevice | undefined
    const remember = () => {
      if (
        choiceGeneration === undefined ||
        choiceGeneration !== this.choiceGeneration ||
        !selectedDevice
      ) {
        return
      }
      try {
        const recent = this.host.getSettings().mobileEmulatorRecentDevices ?? []
        this.host.updateEmulatorSettings?.({
          mobileEmulatorRecentDevices: rememberEmulatorDevice(selectedDevice, recent)
        })
      } catch (error) {
        console.warn('[emulator] Could not save the last-used device', error)
      }
    }
    try {
      const worktreeId = params.worktree
        ? await this.host.resolveEmulatorWorkspaceId(params.worktree)
        : undefined
      assertCurrent()
      const tabs = this.host.getEmulatorTabs?.()
      if (params.split && worktreeId && showsHostWindow && tabs) {
        split = await resolveEmulatorTabSplit(tabs, worktreeId, params.split)
        assertCurrent()
      }
      let device = params.device
      if (!device && worktreeId) {
        // Another backend's session is someone else's (an agent's attach, say), streaming or not;
        // never switch it away.
        const current = bridge.getActiveForWorktree(worktreeId)
        if (current && !ofBackend(current)) {
          throw otherBackendError(current.backend)
        }
        const active = await bridge.getReusableActiveForWorktree(worktreeId)
        assertCurrent()
        const shared =
          params.exclusive &&
          active &&
          bridge.isDeviceOccupiedByOther(worktreeId, active.deviceUdid)
        if (active && !shared) {
          notify(worktreeId, active, params.focus)
          return { attached: true, info: active }
        }
      }
      // Listing runs simctl and adb, so one attach lists at most once.
      let listed: Promise<ListedDevice[]> | undefined
      const listAll = (): Promise<ListedDevice[]> => (listed ??= bridge.listAllDevices())
      const explicit = device
      if (explicit && (params.backend || params.gpu)) {
        const named = (await listAll()).find((item) => namesDevice(item, explicit))
        assertCurrent()
        if (
          params.gpu &&
          (named?.backend !== 'android' || !['avd', 'emulator'].includes(named.detail ?? ''))
        ) {
          throw new EmulatorError(
            'emulator_backend_unsupported',
            'GPU selection requires an Android virtual device.'
          )
        }
        if (named && !ofBackend(named)) {
          throw otherBackendError(named.backend)
        }
      }
      if (params.userInitiated) {
        const all = await listAll()
        const devices = all.filter(ofBackend)
        assertCurrent()
        if (!device) {
          const current = worktreeId
            ? bridge.getActiveForWorktree(worktreeId)?.deviceUdid
            : undefined
          const selection = resolveEmulatorOpeningPreference(settings, devices, current)
          if ('selectionRequired' in selection) {
            // A saved device of a backend this caller can't show is still there, not missing.
            // The saved device is still there when the full list finds it; it is just another backend.
            const unfiltered = resolveEmulatorOpeningPreference(settings, all, current)
            const hidden =
              selection.selectionRequired === 'missing' &&
              !('selectionRequired' in unfiltered && unfiltered.selectionRequired === 'missing')
            return {
              attached: false,
              selectionRequired: hidden ? 'ask' : selection.selectionRequired
            }
          }
          device = selection.device
        }
        const chosen = device
        selectedDevice = devices.find((item) => namesDevice(item, chosen))
        if (!selectedDevice || selectedDevice.isAvailable === false) {
          return { attached: false, selectionRequired: selectedDevice ? 'unavailable' : 'missing' }
        }
      } else if (!device) {
        const listAllDevices = async () => (await listAll()).filter(ofBackend)
        const preferred = await resolveDefaultAttachDevice(
          { listAllDevices },
          {
            current: worktreeId ? bridge.getActiveForWorktree(worktreeId)?.deviceUdid : undefined,
            // The configured device skips the device list, so a backend-limited attach ignores it.
            configured:
              !params.backend && getEmulatorOpeningMode(settings) === 'specific'
                ? (settings.mobileEmulatorDefaultDeviceUdid ?? undefined)
                : undefined,
            isOccupied: (candidate) => bridge.isDeviceOccupiedByOther(worktreeId, candidate)
          }
        )
        device = preferred
        if (params.exclusive && worktreeId) {
          const devices = await listAllDevices()
          const listedPreferred = devices.find((item) => namesDevice(item, preferred))
          if (listedPreferred) {
            held = await bridge.occupancy.holdFirstFree(devices, listedPreferred, worktreeId)
            device = held.device
          }
        }
      }
      if (!device) {
        throw new EmulatorError(
          'emulator_device_not_found',
          emulatorFailureText('noDeviceSpecified')
        )
      }
      if (worktreeId) {
        if (params.exclusive) {
          held ??= await bridge.occupancy.holdDevice(device, worktreeId, true)
          device = held.device
          assertCurrent()
        }
        const reusable = await bridge.getReusableActiveForWorktree(worktreeId, device)
        assertCurrent()
        if (reusable) {
          remember()
          notify(worktreeId, reusable, params.focus)
          return { attached: true, info: reusable }
        }
        // Held even when sharing is fine, so an exclusive attach sees this one while it starts.
        held ??= await bridge.occupancy.holdDevice(device, worktreeId, false)
        device = held.device
        // An agent may have attached another backend since the check above; never switch it away.
        const switching = bridge.getActiveForWorktree(worktreeId)
        if (!params.device && switching && !ofBackend(switching)) {
          throw otherBackendError(switching.backend)
        }
        await bridge.stopActiveForSwitch(worktreeId)
        assertCurrent()
      }
      const lease = await bridge.acquireHelperForDevice(device, {
        gpu: params.gpu ?? settings.mobileEmulatorAndroidGpu
      })
      const { info } = lease
      try {
        assertCurrent()
        if (
          params.worktree &&
          worktreeId &&
          (await this.host.resolveEmulatorWorkspaceId(params.worktree)) !== worktreeId
        ) {
          throw new EmulatorError('emulator_no_active', emulatorFailureText('workspaceChanged'))
        }
        assertCurrent()
      } catch (error) {
        await lease.release({ cleanupIfUnused: true }).catch(() => {})
        if (error instanceof Error && error.message === 'selector_not_found') {
          throw new EmulatorError('emulator_no_active', emulatorFailureText('workspaceChanged'))
        }
        throw error
      }
      if (worktreeId) {
        bridge.registerActiveEmulator(worktreeId, info, { managed: true })
      }
      await lease.release()
      assertCurrent()
      remember()
      if (worktreeId) {
        notify(worktreeId, info, params.focus)
      }
      return { attached: true, info }
    } finally {
      held?.release()
      if (ticket && this.pendingByWorkspace.get(params.worktree) === ticket) {
        this.pendingByWorkspace.delete(params.worktree)
      }
    }
  }
}
