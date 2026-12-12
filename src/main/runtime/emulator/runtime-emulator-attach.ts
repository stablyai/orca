import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import { EmulatorError } from '../../emulator/emulator-errors'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import { resolveDefaultAttachDevice } from '../../emulator/emulator-default-attach-device'
import {
  rememberEmulatorDevice,
  resolveEmulatorOpeningPreference
} from '../../emulator/emulator-opening-preference'
import type { RuntimeEmulatorCommandHost } from './runtime-emulator-commands'
import { assertEmulatorEnabled } from './runtime-emulator-inventory'
import type { EmulatorBackendKind, EmulatorSessionInfo } from '../../emulator/emulator-types'
import {
  getEmulatorOpeningMode,
  type EmulatorSelectionRequired
} from '../../../shared/emulator/emulator-opening-preferences'
import { emulatorBindingKey } from '../../../shared/emulator/emulator-pane-binding'

export type RuntimeEmulatorAttachParams = {
  device?: string
  /** Only devices of this backend; a paired desktop shows a server's iOS simulators only. */
  backend?: EmulatorBackendKind
  worktree?: string
  /** An extra pane's own binding: it switches and stops only its device and notifies no window. */
  pane?: string
  /** With pane: take back only the session the binding already streams (a reloaded window). */
  reuseOnly?: boolean
  focus?: boolean
  userInitiated?: boolean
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
      openTab?: boolean
    ) => void
  ) {}

  /** `showsHostWindow: false`: a caller whose pane is on another person's computer; the host's
   *  window opens and focuses nothing for it, though a pane it already shows still gets the session. */
  async attach(
    params: RuntimeEmulatorAttachParams,
    { showsHostWindow = true }: { showsHostWindow?: boolean } = {}
  ): Promise<Result> {
    const notify = (worktreeId: string, info: EmulatorSessionInfo, focus?: boolean): void => {
      // The pane that asked takes its result directly; a worktree event would redirect the others.
      if (params.pane) {
        return
      }
      if (showsHostWindow) {
        this.notify(worktreeId, info, focus)
      } else {
        this.notify(worktreeId, info, false, false)
      }
    }
    const settings = this.host.getSettings()
    assertEmulatorEnabled(settings)
    const ofBackend = (item: { backend?: EmulatorBackendKind }) =>
      !params.backend || item.backend === params.backend
    const choiceGeneration =
      params.userInitiated && params.device ? ++this.choiceGeneration : undefined
    const bridge = this.requireBridge()
    const ticket = params.userInitiated ? Symbol() : undefined
    const pendingKey =
      params.worktree === undefined ? undefined : emulatorBindingKey(params.worktree, params.pane)
    if (ticket) {
      this.pendingByWorkspace.set(pendingKey, ticket)
    }
    const assertCurrent = () => {
      if (ticket && this.pendingByWorkspace.get(pendingKey) !== ticket) {
        throw new EmulatorError(
          'emulator_attach_superseded',
          'A newer device selection replaced this connection.'
        )
      }
    }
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
      const bindingId = worktreeId ? emulatorBindingKey(worktreeId, params.pane) : undefined
      assertCurrent()
      if (params.reuseOnly && params.pane) {
        // A reload must never boot or switch a device; with nothing to take back, the pane waits.
        const active = bindingId
          ? await bridge.getReusableActiveForWorktree(bindingId, params.device)
          : null
        assertCurrent()
        // Another backend's session is never handed to a caller that can't show it.
        if (active && !ofBackend(active)) {
          throw otherBackendError(active.backend)
        }
        return active ? { attached: true, info: active } : { attached: false }
      }
      let device = params.device
      if (!device && worktreeId && bindingId) {
        // Another backend's session is someone else's (an agent's attach, say), streaming or not;
        // never switch it away.
        const current = bridge.getActiveForWorktree(bindingId)
        if (current && !ofBackend(current)) {
          throw otherBackendError(current.backend)
        }
        const active = await bridge.getReusableActiveForWorktree(bindingId)
        assertCurrent()
        if (active) {
          notify(worktreeId, active, params.focus)
          return { attached: true, info: active }
        }
      }
      // Listing runs simctl and adb, so one attach lists at most once.
      let listed: Promise<ListedDevice[]> | undefined
      const listAll = (): Promise<ListedDevice[]> => (listed ??= bridge.listAllDevices())
      const explicit = device
      if (explicit && params.backend) {
        const named = (await listAll()).find((item) => namesDevice(item, explicit))
        assertCurrent()
        if (named && !ofBackend(named)) {
          throw otherBackendError(named.backend)
        }
      }
      if (params.userInitiated) {
        const all = await listAll()
        const devices = all.filter(ofBackend)
        assertCurrent()
        if (!device) {
          const current = bindingId ? bridge.getActiveForWorktree(bindingId)?.deviceUdid : undefined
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
      } else {
        const listAllDevices = async () => (await listAll()).filter(ofBackend)
        device ??= await resolveDefaultAttachDevice(
          { listAllDevices },
          {
            current: bindingId ? bridge.getActiveForWorktree(bindingId)?.deviceUdid : undefined,
            // The configured device skips the device list, so a backend-limited attach ignores it.
            configured:
              !params.backend && getEmulatorOpeningMode(settings) === 'specific'
                ? (settings.mobileEmulatorDefaultDeviceUdid ?? undefined)
                : undefined
          }
        )
      }
      if (!device) {
        throw new EmulatorError(
          'emulator_device_not_found',
          emulatorFailureText('noDeviceSpecified')
        )
      }
      if (worktreeId && bindingId) {
        const reusable = await bridge.getReusableActiveForWorktree(bindingId, device)
        assertCurrent()
        if (reusable) {
          remember()
          notify(worktreeId, reusable, params.focus)
          return { attached: true, info: reusable }
        }
        // An agent may have attached another backend since the check above; never switch it away.
        const switching = bridge.getActiveForWorktree(bindingId)
        if (!params.device && switching && !ofBackend(switching)) {
          throw otherBackendError(switching.backend)
        }
        await bridge.stopActiveForSwitch(bindingId)
        assertCurrent()
      }
      const lease = await bridge.acquireHelperForDevice(device)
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
      if (bindingId) {
        bridge.registerActiveEmulator(bindingId, info, { managed: true })
      }
      await lease.release()
      assertCurrent()
      remember()
      if (worktreeId) {
        notify(worktreeId, info, params.focus)
      }
      return { attached: true, info }
    } finally {
      if (ticket && this.pendingByWorkspace.get(pendingKey) === ticket) {
        this.pendingByWorkspace.delete(pendingKey)
      }
    }
  }
}
