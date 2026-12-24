import type { AndroidViewerAccess } from '../../emulator/android/android-viewer-grants'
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

export type RuntimeEmulatorAttachParams = {
  device?: string
  /** Request the H.264 transport for an Android session on a paired desktop. */
  pairedAndroidVideo?: boolean
  androidAudience?: {
    peer: string
    access(device: ListedDevice, workspace?: string): AndroidViewerAccess
  }
  backend?: EmulatorBackendKind
  worktree?: string
  focus?: boolean
  userInitiated?: boolean
}
type Result = {
  access?: AndroidViewerAccess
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
  private readonly matchingStarts = new Map<
    string | undefined,
    { key: string; result: Promise<Result> }
  >()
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
    if (!params.userInitiated) {
      return this.open(params, showsHostWindow)
    }
    const workspace = params.worktree
    const key = JSON.stringify([
      params.device,
      params.backend,
      params.focus,
      showsHostWindow,
      params.androidAudience?.peer
    ])
    const pending = this.matchingStarts.get(workspace)
    if (params.device && pending?.key === key) {
      return pending.result
    }
    const result = this.open(params, showsHostWindow)
    this.matchingStarts.set(workspace, { key, result })
    try {
      return await result
    } finally {
      if (this.matchingStarts.get(workspace)?.result === result) {
        this.matchingStarts.delete(workspace)
      }
    }
  }

  private async open(
    params: RuntimeEmulatorAttachParams,
    showsHostWindow: boolean
  ): Promise<Result> {
    const notify = (worktreeId: string, info: EmulatorSessionInfo, focus?: boolean): void =>
      showsHostWindow
        ? this.notify(worktreeId, info, focus)
        : this.notify(worktreeId, info, false, false)
    const settings = this.host.getSettings()
    assertEmulatorEnabled(settings)
    const ofBackend = (item: { backend?: EmulatorBackendKind }) =>
      !params.backend || item.backend === params.backend
    const choiceGeneration =
      params.userInitiated && params.device ? ++this.choiceGeneration : undefined
    const bridge = this.requireBridge()
    const ticket = params.userInitiated ? Symbol() : undefined
    if (ticket) {
      this.pendingByWorkspace.set(params.worktree, ticket)
    }
    const assertCurrent = (access?: AndroidViewerAccess) => {
      if (access && !access.allowed()) {
        throw new Error('Android viewer access was withdrawn.')
      }
      if (ticket && this.pendingByWorkspace.get(params.worktree) !== ticket) {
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
      assertCurrent()
      let listed: Promise<ListedDevice[]> | undefined
      const listAll = (): Promise<ListedDevice[]> => (listed ??= bridge.listAllDevices())
      const authorize = async (id: string) => {
        if (!params.androidAudience) {
          return undefined
        }
        const rows = await listAll()
        const row = rows.find((d) => d.id === id) ?? rows.find((d) => namesDevice(d, id))
        assertCurrent()
        if (!row) {
          throw new Error('Refresh the device list and select a device.')
        }
        if (row.backend !== 'android') {
          return undefined
        }
        const access = params.androidAudience.access(row, worktreeId)
        if (!access.allowed()) {
          throw new Error(
            'This workspace does not have Android viewer access. Check sharing on the device host.'
          )
        }
        return access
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
        if (active) {
          const access =
            active.backend === 'android' ? await authorize(active.deviceUdid) : undefined
          assertCurrent()
          notify(worktreeId, active, params.focus)
          return { attached: true, info: active, access }
        }
      }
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
      } else {
        const listAllDevices = async () => (await listAll()).filter(ofBackend)
        device ??= await resolveDefaultAttachDevice(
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
      }
      if (!device) {
        throw new EmulatorError(
          'emulator_device_not_found',
          emulatorFailureText('noDeviceSpecified')
        )
      }
      const access = params.androidAudience ? await authorize(device) : undefined
      assertCurrent(access)
      if (worktreeId) {
        const reusable = await bridge.getReusableActiveForWorktree(worktreeId, device)
        assertCurrent(access)
        if (reusable) {
          remember()
          notify(worktreeId, reusable, params.focus)
          return { attached: true, info: reusable, access }
        }
        if (access && params.worktree) {
          if ((await this.host.resolveEmulatorWorkspaceId(params.worktree)) !== worktreeId) {
            throw new EmulatorError('emulator_no_active', emulatorFailureText('workspaceChanged'))
          }
          assertCurrent(access)
        }
        // An agent may have attached another backend since the check above; never switch it away.
        const switching = bridge.getActiveForWorktree(worktreeId)
        if (!params.device && switching && !ofBackend(switching)) {
          throw otherBackendError(switching.backend)
        }
        await bridge.stopActiveForSwitch(worktreeId)
        assertCurrent(access)
      }
      const lease = await bridge.acquireHelperForDevice(device)
      const { info } = lease
      try {
        assertCurrent(access)
        if (
          params.worktree &&
          worktreeId &&
          (await this.host.resolveEmulatorWorkspaceId(params.worktree)) !== worktreeId
        ) {
          throw new EmulatorError('emulator_no_active', emulatorFailureText('workspaceChanged'))
        }
        assertCurrent(access)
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
      return { attached: true, info, access }
    } finally {
      if (ticket && this.pendingByWorkspace.get(params.worktree) === ticket) {
        this.pendingByWorkspace.delete(params.worktree)
      }
    }
  }
}
