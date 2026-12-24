import { platform } from 'node:os'
import { EmulatorError } from './emulator-errors'
import type { EmulatorActiveSession, EmulatorSessionInfo } from './emulator-types'
import type { SimulatorDevice } from './simctl-simulator-devices'
import type { EmulatorBridgeOptions } from './emulator-bridge-types'
import type { EmulatorGesturePoint } from './emulator-gesture-sender'
import { EmulatorSessionRegistry } from './emulator-session-registry'
import {
  EmulatorStartLeaseRegistry,
  type EmulatorStartLease
} from './emulator-start-lease-registry'
import { listAvailableEmulatorDevices } from './emulator-device-inventory'
import { deriveAxUrlFromStreamUrl } from './serve-sim-detached-session'
import { IosEmulatorBackend } from './backends/ios-emulator-backend'
import { AndroidEmulatorBackend } from './backends/android-emulator-backend'
import type {
  EmulatorBackend,
  EmulatorBackendCapabilities,
  EmulatorBackendKind,
  EmulatorDevice,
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
  readonly androidBackend: AndroidEmulatorBackend

  constructor(options: EmulatorBridgeOptions = {}) {
    const socketFor = (id: string) => this.sessionRegistry.getSession(id)?.wsUrl ?? null
    this.iosBackend = new IosEmulatorBackend(options, socketFor)
    this.androidBackend = new AndroidEmulatorBackend()
    // Register all backends so explicit targets reach their own host-support errors.
    this.backends = [this.iosBackend, this.androidBackend]
  }

  listBackends(): EmulatorBackend[] {
    return this.backends
  }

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
    device?: string
  ): Promise<EmulatorSessionInfo | null> {
    const active = this.getActiveForWorktree(worktreeId)
    if (!active) {
      return null
    }
    const backend = this.backendForActiveWorktree(worktreeId)
    if (!backend) {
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

  private async stopActiveForWorktreeInternal(
    worktreeId: string,
    options: { shutdownDevice?: boolean; managedOnly?: boolean } = {}
  ): Promise<string | null> {
    const key = this.sessionRegistry.getActiveSessionKey(worktreeId)
    if (!key) {
      return null
    }
    const session = this.sessionRegistry.getSession(key)
    this.sessionRegistry.unregisterWorktree(worktreeId)
    if (!session || (options.managedOnly && !session.managed)) {
      return null
    }
    if (this.sessionRegistry.hasActiveWorktreeForSession(key)) {
      return session.deviceUdid
    }
    const backend = this.backendForKind(session.backend)
    if (!backend) {
      return null
    }
    const sessionInfo = this.sessionRegistry.toSessionInfo(session)
    await this.startLeases.cleanupWhenIdle(
      backend,
      sessionInfo,
      (info) => this.sessionRegistry.hasActiveWorktreeForSession(info.deviceUdid),
      {
        includeOrphaned: !options.managedOnly,
        shutdownDevice: options.shutdownDevice
      }
    )
    if (!this.sessionRegistry.hasActiveWorktreeForSession(key)) {
      this.sessionRegistry.clearSessionAndWorktrees(key)
    }
    return session.deviceUdid
  }

  async shutdownActiveManagedForWorktree(worktreeId: string): Promise<string | null> {
    return this.stopActiveManagedForWorktree(worktreeId, { shutdownDevice: true })
  }

  async tap(x: number, y: number, opts?: EmulatorTargetOpts): Promise<void> {
    const { backend, device } = await this.resolveTarget(opts)
    await backend.tap(device, x, y)
  }

  async gesture(points: EmulatorGesturePoint[], opts?: EmulatorTargetOpts): Promise<void> {
    if (points.length === 0) {
      return
    }
    const { backend, udid } = await this.resolveTargetUdid(opts)
    await backend.gesture(udid, points, this.sessionRegistry.getSession(udid)?.wsUrl ?? null)
  }

  async type(text: string, opts?: EmulatorTargetOpts, paste = false): Promise<void> {
    const { backend, device } = await this.resolveTarget(opts)
    await backend.type(device, text, paste)
  }

  typeSharedSimulator(info: EmulatorSessionInfo, text: string): Promise<void> {
    return this.iosBackend.type(info.deviceUdid, text, false, info.wsUrl)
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

  async accessibilityTree(opts?: EmulatorTargetOpts): Promise<unknown> {
    return this.runCapability('accessibilityTree', opts, async (backend, device) => {
      if (backend.kind !== 'ios') {
        return backend.accessibilityTree!(device)
      }
      const udid = await backend.resolveDeviceId(device)
      const worktreeId = opts?.worktreeId
      // Explicit device reads must work without an active workspace attachment.
      const session =
        (worktreeId ? this.getActiveForWorktree(worktreeId) : null) ??
        this.sessionRegistry.getSession(udid)
      if (worktreeId && session && session.deviceUdid !== udid) {
        throw new EmulatorError(
          'emulator_no_active',
          `iOS simulator ${udid} is not active for this worktree (active: ${session.deviceUdid}); attach the requested simulator first.`
        )
      }
      // Older registered sessions may lack the AX URL derived for fresh sessions.
      const axUrl = session?.axUrl ?? deriveAxUrlFromStreamUrl(session?.streamUrl)
      return backend.accessibilityTree!(udid, axUrl)
    })
  }

  /** Renderers name only a device; main resolves its registered helper so they cannot pick hosts. */
  getIosVideoStreamUrl(deviceUdid: string): string | null {
    return this.sessionRegistry.getIosVideoStreamUrl(deviceUdid)
  }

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

  async acquireHelperForDevice(device: string): Promise<EmulatorStartLease> {
    const backend = await this.backendForDevice(device)
    return this.startLeases.acquire(backend, device, (info) =>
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
    await Promise.allSettled(
      this.sessionRegistry.listSessions().map(async (session) => {
        const backend = this.backendForKind(session.backend)
        if (!session.managed) {
          await backend?.restoreHardwareKeyboardLayout?.(session.deviceUdid)
          return
        }
        await backend
          ?.stopHelperForDevice(session.deviceUdid, { helperPid: session.pid })
          .catch(() => {})
        await backend
          ?.shutdownDevice(session.deviceUdid, { onlyIfBootedByOrca: true })
          .catch(() => {})
      })
    )
    await Promise.allSettled(
      this.backends.map(async (backend) => backend.shutdownDevicesBootedByOrca?.())
    )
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
    const registered = this.sessionRegistry.getSession(device)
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
