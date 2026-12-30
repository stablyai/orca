import { tearDownEmulators } from './emulator-quit-teardown'
import { platform } from 'node:os'
import type { EmulatorKeyName } from '#shared/emulator/emulator-key-name'
import { stopSimulatorClipboardWatches } from './simulator-host-clipboard'
import type { AxOrientation } from './serve-sim-ax-normalization'
import { EmulatorError } from './emulator-errors'
import type { EmulatorActiveSession, EmulatorSessionInfo } from './emulator-types'
import { normalizeSimulatorUdid, type SimulatorDevice } from './simctl-simulator-devices'
import type { EmulatorBridgeOptions } from './emulator-bridge-types'
import type { EmulatorGesturePoint } from './emulator-gesture-sender'
import { assertExactRunningDevice } from './sensitive-text-input'
import {
  type ActiveEmulatorStopOptions,
  stopActiveEmulatorForWorktree
} from './emulator-active-session-stop'
import { EmulatorSessionRegistry } from './emulator-session-registry'
import { EmulatorStartLeaseRegistry } from './emulator-start-lease-registry'
import { listAvailableEmulatorDevices } from './emulator-device-inventory'
import { IosEmulatorBackend } from './backends/ios-emulator-backend'
import { AndroidEmulatorBackend } from './backends/android-emulator-backend'
import type {
  EmulatorBackend,
  EmulatorBackendCapabilities,
  EmulatorBackendKind,
  EmulatorDevice,
  EmulatorStartOptions,
  EmulatorTargetOpts
} from './backends/emulator-backend'

/** The device whose session ended, and the worktrees that had it active. */
export type EmulatorEndedSession = { deviceUdid: string; worktreeIds: string[] }

export class EmulatorBridge {
  private readonly sessionRegistry = new EmulatorSessionRegistry()
  private readonly startLeases = new EmulatorStartLeaseRegistry()
  // Sync after teardown would rewrite a layout restore already put back.
  private tearingDown = false
  private readonly backends: EmulatorBackend[]
  private readonly iosBackend: IosEmulatorBackend
  private readonly androidBackend: AndroidEmulatorBackend

  constructor(options: EmulatorBridgeOptions = {}) {
    this.iosBackend = new IosEmulatorBackend(
      options,
      (udid) => this.sessionRegistry.getSession(udid)?.wsUrl ?? null
    )
    this.androidBackend = new AndroidEmulatorBackend()
    // Register all backends so explicit targets reach their own host-support errors.
    this.backends = [this.iosBackend, this.androidBackend]
  }

  listBackends = (): EmulatorBackend[] => this.backends

  async listAllDevices(): Promise<EmulatorDevice[]> {
    return listAvailableEmulatorDevices(this.backends)
  }

  async listSimulators(): Promise<SimulatorDevice[]> {
    return this.iosBackend.listSimulators()
  }

  async listActiveSessions(worktreeId?: string): Promise<EmulatorActiveSession[]> {
    return this.sessionRegistry.listLiveActive(worktreeId, (kind) => this.backendForKind(kind))
  }

  async checkServeSimAvailable(): Promise<void> {
    return this.iosBackend.checkServeSimAvailable()
  }

  isDeviceOccupiedByOther(worktreeId: string | undefined, deviceId: string): boolean {
    return this.sessionRegistry.hasActiveWorktreeForSession(deviceId, worktreeId)
  }

  registerActiveEmulator(
    worktreeId: string,
    info: EmulatorSessionInfo,
    options: { managed?: boolean; backend?: EmulatorBackendKind } = {}
  ): void {
    this.sessionRegistry.registerActive(worktreeId, info, options)
  }

  attachedWorktrees = (): string[] => this.sessionRegistry.attachedWorktrees()

  unregisterActiveEmulator(worktreeId: string): void {
    this.sessionRegistry.unregisterWorktree(worktreeId)
  }

  getActiveForWorktree(worktreeId?: string): EmulatorSessionInfo | null {
    return this.sessionRegistry.getActiveForWorktree(worktreeId)
  }

  // Keep slow-booting Android devices alive across switches for fast reattachment.
  async stopActiveForSwitch(worktreeId: string): Promise<string | null> {
    const keepAlive = this.backendForActiveWorktree(worktreeId)?.kind === 'android'
    return this.stopActiveForWorktreeInternal(worktreeId, { shutdownDevice: !keepAlive })
  }

  async getReusableActiveForWorktree(
    worktreeId: string,
    device?: string,
    kind?: EmulatorBackendKind
  ): Promise<EmulatorSessionInfo | null> {
    const active = this.getActiveForWorktree(worktreeId)
    const backend = this.backendForActiveWorktree(worktreeId)
    if (!active || !backend || (kind && backend.kind !== kind)) {
      return null
    }
    if (device) {
      // An unbooted AVD cannot resolve yet; let the caller fall through to a fresh attach.
      const resolved = await backend.resolveDeviceId(device).catch(() => null)
      if (resolved !== active.deviceUdid) {
        return null
      }
    }
    return (await backend.isSessionReusable(active)) ? active : null
  }

  async stopActiveManagedForWorktree(
    worktreeId: string,
    options: { shutdownDevice?: boolean } = {}
  ): Promise<string | null> {
    return this.stopActiveForWorktreeInternal(worktreeId, { ...options, managedOnly: true })
  }

  private stopActiveForWorktreeInternal(
    worktreeId: string,
    options: ActiveEmulatorStopOptions = {}
  ): Promise<string | null> {
    return stopActiveEmulatorForWorktree(
      {
        sessionRegistry: this.sessionRegistry,
        startLeases: this.startLeases,
        backendForKind: (kind) => this.backendForKind(kind)
      },
      worktreeId,
      options
    )
  }

  async shutdownActiveManagedForWorktree(worktreeId: string): Promise<string | null> {
    return this.stopActiveManagedForWorktree(worktreeId, { shutdownDevice: true })
  }

  async tap(
    x: number,
    y: number,
    opts?: EmulatorTargetOpts,
    axOrientation?: AxOrientation
  ): Promise<void> {
    const { backend, device } = await this.resolveTarget(opts)
    await backend.tap(device, x, y, axOrientation)
  }

  async gesture(points: EmulatorGesturePoint[], opts?: EmulatorTargetOpts): Promise<void> {
    if (points.length === 0) {
      return
    }
    const { backend, udid } = await this.resolveTargetUdid(opts)
    await backend.gesture(udid, points, this.sessionRegistry.getSession(udid)?.wsUrl ?? null)
  }

  async type(text: string, opts?: EmulatorTargetOpts, paste = false, sensitive = false) {
    const { backend, device } = await this.resolveTarget(opts)
    if (sensitive) {
      await assertExactRunningDevice(backend, opts?.device ?? opts?.emulator)
    }
    await backend.type(device, text, paste, sensitive)
  }

  async typeOnScreen(text: string, opts?: EmulatorTargetOpts, sensitive = false): Promise<void> {
    const { backend, device } = await this.resolveTarget(opts)
    if (sensitive) {
      await assertExactRunningDevice(backend, opts?.device ?? opts?.emulator)
    }
    if (!backend.typeOnScreen) {
      throw new EmulatorError(
        'emulator_unsupported',
        'Nothing was typed: --on-screen works on iOS simulators only.'
      )
    }
    const axUrl = this.sessionRegistry.resolveIosAxUrl(device, opts?.worktreeId)
    await backend.typeOnScreen(device, text, { sensitive, axUrl })
  }

  async key(key: EmulatorKeyName, opts?: EmulatorTargetOpts): Promise<void> {
    const { backend, device } = await this.resolveTarget(opts)
    await backend.key(device, key)
  }

  async syncKeyboardLayout(opts?: EmulatorTargetOpts): Promise<boolean> {
    const { backend, device } = await this.resolveTarget(opts)
    return (!this.tearingDown && (await backend.syncHardwareKeyboardLayout?.(device))) || false
  }

  async button(name: string, opts?: EmulatorTargetOpts): Promise<void> {
    const { backend, device } = await this.resolveTarget(opts)
    await backend.button(device, name)
  }

  async rotate(orientation: string, opts?: EmulatorTargetOpts): Promise<void> {
    const { backend, device } = await this.resolveTarget(opts)
    await backend.rotate(device, orientation)
  }

  async exec(command: string, opts?: EmulatorTargetOpts): Promise<unknown> {
    const { backend, device } = await this.resolveTarget(opts)
    return backend.exec(device, command)
  }

  async accessibilityTree(opts?: EmulatorTargetOpts, readTimeoutMs?: number): Promise<unknown> {
    return this.runCapability('accessibilityTree', opts, async (backend, device) => {
      if (backend.kind !== 'ios') {
        return backend.accessibilityTree!(device)
      }
      const udid = await backend.resolveDeviceId(device)
      const axUrl = this.sessionRegistry.resolveIosAxUrl(udid, opts?.worktreeId)
      return backend.accessibilityTree!(udid, axUrl, readTimeoutMs)
    })
  }

  /** Renderers name only a device; main resolves its registered helper so they cannot pick hosts. */
  getIosVideoStreamUrl = (udid: string) => this.sessionRegistry.getIosVideoStreamUrl(udid)
  getIosDeviceForStreamUrl = (url: string) => this.sessionRegistry.getIosDeviceForStreamUrl(url)

  async runCapability<T>(
    capability: keyof EmulatorBackendCapabilities,
    opts: EmulatorTargetOpts | undefined,
    run: (backend: EmulatorBackend, deviceId: string) => Promise<T>
  ): Promise<T> {
    const { backend, device } = await this.resolveTarget(opts)
    if (!backend.capabilities[capability]) {
      throw new EmulatorError(
        'emulator_unsupported',
        `${capability} is not supported by the ${backend.kind} emulator backend`
      )
    }
    return run(backend, device)
  }

  /** `kind` is the device's known backend; a simulator and an AVD can share a name. */
  async acquireHelperForDevice(
    device: string,
    options: EmulatorStartOptions = {},
    kind?: EmulatorBackendKind
  ) {
    const backend = (kind && this.backendForKind(kind)) || (await this.backendForDevice(device))
    return this.startLeases.acquire(backend, device, options, (info) =>
      this.sessionRegistry.hasActiveWorktreeForSession(info.deviceUdid)
    )
  }

  async kill(device?: string, worktreeId?: string): Promise<EmulatorEndedSession> {
    const { backend, udid } = await this.resolveTargetUdid({ device, worktreeId })
    await backend.stopHelperForDevice(udid, {
      helperPid: this.sessionRegistry.getSession(udid)?.pid,
      includeOrphaned: true
    })
    return { deviceUdid: udid, worktreeIds: this.sessionRegistry.clearSessionAndWorktrees(udid) }
  }

  /** Ends this session only while its own helper serves the device; a newer attach keeps its helper. */
  async endSession({ deviceUdid, helperPid }: EmulatorSessionInfo): Promise<EmulatorEndedSession> {
    const session = this.sessionRegistry.getSession(deviceUdid)
    const isCurrent = (): boolean => {
      const current = this.sessionRegistry.getSession(deviceUdid)
      return current !== undefined && current.pid === helperPid
    }
    if (!session || !isCurrent()) {
      return { deviceUdid, worktreeIds: [] }
    }
    await this.backendForKind(session.backend)?.stopHelperForDevice(deviceUdid, { helperPid })
    const worktreeIds = isCurrent() ? this.sessionRegistry.clearSessionAndWorktrees(deviceUdid) : []
    return { deviceUdid, worktreeIds }
  }

  async shutdown(device?: string, worktreeId?: string): Promise<EmulatorEndedSession> {
    const { backend, udid } = await this.resolveTargetUdid({ device, worktreeId })
    await backend.stopHelperForDevice(udid, {
      helperPid: this.sessionRegistry.getSession(udid)?.pid,
      includeOrphaned: true
    })
    await backend.shutdownDevice(udid)
    return { deviceUdid: udid, worktreeIds: this.sessionRegistry.clearSessionAndWorktrees(udid) }
  }

  hasLiveManagedSessions(): Promise<boolean> {
    return this.sessionRegistry.pruneGoneManagedSessions((kind) => this.backendForKind(kind))
  }

  async destroyAllSessions(): Promise<void> {
    this.tearingDown = true
    stopSimulatorClipboardWatches()
    await tearDownEmulators(this.backends, this.sessionRegistry.listSessions())
    this.sessionRegistry.clear()
  }

  private async resolveTarget(
    opts?: EmulatorTargetOpts
  ): Promise<{ backend: EmulatorBackend; device: string }> {
    const explicit = opts?.device ?? opts?.emulator
    if (explicit) {
      return { backend: await this.backendForDevice(explicit), device: explicit }
    }
    if (opts?.worktreeId) {
      const active = this.getActiveForWorktree(opts.worktreeId)
      const backend = this.backendForActiveWorktree(opts.worktreeId)
      if (active && backend) {
        return { backend, device: active.deviceUdid }
      }
    }
    throw new EmulatorError(
      'emulator_no_active',
      'No active emulator for this worktree — use orca emulator attach or open the pane'
    )
  }

  /** The worktrees whose session `kill` or `shutdown` on this target would end. */
  async worktreesUsing(opts: EmulatorTargetOpts): Promise<string[]> {
    const { udid } = await this.resolveTargetUdid(opts)
    return this.sessionRegistry.worktreesOf(udid)
  }

  private async resolveTargetUdid(
    opts?: EmulatorTargetOpts
  ): Promise<{ backend: EmulatorBackend; udid: string }> {
    const { backend, device } = await this.resolveTarget(opts)
    return { backend, udid: await backend.resolveDeviceId(device) }
  }

  private backendForKind(kind: EmulatorBackendKind): EmulatorBackend | null {
    return this.backends.find((backend) => backend.kind === kind) ?? null
  }

  private backendForActiveWorktree(worktreeId: string): EmulatorBackend | null {
    const key = this.sessionRegistry.getActiveSessionKey(worktreeId)
    const session = key ? this.sessionRegistry.getSession(key) : undefined
    return session ? this.backendForKind(session.backend) : null
  }

  private async backendForDevice(device: string): Promise<EmulatorBackend> {
    const registered = this.sessionRegistry.getSession(normalizeSimulatorUdid(device))
    for (const backend of this.backends) {
      if (registered ? backend.kind === registered.backend : await backend.ownsDevice(device)) {
        return backend
      }
    }
    // Choose the host's backend so unknown devices produce the relevant setup error.
    return (
      this.backends.find((backend) => backend.isSupportedOnHost()) ??
      (platform() === 'darwin' ? this.iosBackend : this.androidBackend)
    )
  }
}
