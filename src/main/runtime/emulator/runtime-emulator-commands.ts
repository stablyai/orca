import { getRuntimeDesktopSurface } from '../construction/runtime-desktop-surface'
import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import { EmulatorError } from '../../emulator/emulator-errors'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import type { EmulatorAvailability } from '../../emulator/emulator-availability'
import {
  inspectHostEmulatorAvailability,
  listHostEmulatorDevices,
  listHostSimulators
} from './runtime-emulator-inventory'
import { RuntimeEmulatorAttach, type RuntimeEmulatorAttachParams } from './runtime-emulator-attach'
import { setConfiguredAndroidSdkPath } from '../../emulator/android/android-sdk-host-discovery'
import type { EmulatorGesturePoint } from '../../emulator/emulator-gesture-sender'
import { assertWorktreeInputNotShadowedByDeviceHub } from '../../emulator/emulator-pane-input-check'
import type { EmulatorActiveSession } from '../../emulator/emulator-types'
import type { SimulatorDevice } from '../../emulator/simctl-simulator-devices'
import type { EmulatorDevice } from '../../emulator/backends/emulator-backend'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { emulatorBindingKey } from '../../../shared/emulator/emulator-pane-binding'
import { resolveEmulatorCleanupBindingId } from './emulator-cleanup-binding'

type EmulatorHostSettings = Pick<
  GlobalSettings,
  | 'mobileEmulatorEnabled'
  | 'mobileEmulatorDefaultDeviceUdid'
  | 'androidSdkPath'
  | 'mobileEmulatorOpeningMode'
  | 'mobileEmulatorRecentDevices'
>

export type RuntimeEmulatorCommandHost = {
  getEmulatorBridge(): EmulatorBridge | null
  ensureEmulatorBridge?(): Promise<EmulatorBridge | null>
  resolveEmulatorWorkspaceId(selector: string): Promise<string>
  resolveEmulatorCleanupWorkspaceId(selector: string): Promise<string>
  getAuthoritativeWindowId(): number
  getSettings(): EmulatorHostSettings
  updateEmulatorSettings?(updates: Pick<GlobalSettings, 'mobileEmulatorRecentDevices'>): void
  /** Runs `cleanup` when that socket closes. */
  onConnectionClosed?(key: string, cleanup: () => void, connectionId: string): void
}

type EmulatorTargetParams = { device?: string; emulator?: string; worktree?: string }
type PaneParam = { pane?: string }

export class RuntimeEmulatorCommands {
  private readonly attachCommands: RuntimeEmulatorAttach
  constructor(private readonly host: RuntimeEmulatorCommandHost) {
    this.attachCommands = new RuntimeEmulatorAttach(
      host,
      () => this.requireEmulatorBridge(),
      (worktreeId, info, focus, openTab = true) => {
        // `openTab: false`: only a pane the window already shows takes the session.
        const shown = openTab ? {} : { openTab }
        this.sendToRenderer('ui:emulatorAutoAttach', { worktreeId, info, ...shown })
        if (focus) {
          this.notifyRendererEmulatorPaneFocus(worktreeId)
        }
      }
    )
  }

  private requireEmulatorBridge(): EmulatorBridge {
    const bridge = this.host.getEmulatorBridge()
    if (!bridge) {
      throw new EmulatorError('emulator_no_active', emulatorFailureText('noSession'))
    }
    setConfiguredAndroidSdkPath(this.host.getSettings().androidSdkPath ?? null)
    return bridge
  }

  // RPC must serialize result; undefined would omit it and fail CLI schema validation.
  private static readonly OK = { ok: true as const }

  async emulatorTap(
    params: EmulatorTargetParams & PaneParam & { x: number; y: number }
  ): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveBindingId(params.worktree, params.pane)
    await bridge.tap(params.x, params.y, { device: params.device ?? params.emulator, worktreeId })
    return RuntimeEmulatorCommands.OK
  }

  async emulatorGesture(params: {
    points: EmulatorGesturePoint[]
    pane?: string
    device?: string
    emulator?: string
    worktree?: string
  }): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveBindingId(params.worktree, params.pane)
    await bridge.gesture(params.points, { device: params.device ?? params.emulator, worktreeId })
    return RuntimeEmulatorCommands.OK
  }

  async emulatorType(params: {
    text: string
    paste?: boolean
    pane?: string
    device?: string
    emulator?: string
    worktree?: string
  }): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveBindingId(params.worktree, params.pane)
    const target = { device: params.device ?? params.emulator, worktreeId }
    await bridge.type(params.text, target, params.paste === true)
    return RuntimeEmulatorCommands.OK
  }

  async emulatorButton(params: {
    name: string
    pane?: string
    device?: string
    emulator?: string
    worktree?: string
  }): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveBindingId(params.worktree, params.pane)
    await bridge.button(params.name, { device: params.device ?? params.emulator, worktreeId })
    return RuntimeEmulatorCommands.OK
  }

  async emulatorRotate(params: {
    orientation: string
    pane?: string
    device?: string
    emulator?: string
    worktree?: string
  }): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveBindingId(params.worktree, params.pane)
    await bridge.rotate(params.orientation, {
      device: params.device ?? params.emulator,
      worktreeId
    })
    return RuntimeEmulatorCommands.OK
  }

  // The pane sends physical keys only once the simulator's hardware layout matches the Mac's.
  async emulatorSyncKeyboardLayout(params: {
    worktree?: string
    pane?: string
  }): Promise<{ physicalKeys: boolean }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveBindingId(params.worktree, params.pane)
    return { physicalKeys: await bridge.syncKeyboardLayout({ worktreeId }) }
  }

  // Pane touches skip main, so the pane asks whether the active simulator still accepts input.
  async emulatorCheckInput(params: { worktree?: string; pane?: string }): Promise<{ ok: true }> {
    const worktreeId = await this.resolveBindingId(params.worktree, params.pane)
    await assertWorktreeInputNotShadowedByDeviceHub(this.requireEmulatorBridge(), worktreeId)
    return RuntimeEmulatorCommands.OK
  }

  async emulatorExec(params: {
    command: string
    device?: string
    emulator?: string
    worktree?: string
  }): Promise<unknown> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    return bridge.exec(params.command, {
      device: params.device,
      emulator: params.emulator,
      worktreeId
    })
  }

  emulatorAttach(params: RuntimeEmulatorAttachParams, options?: { showsHostWindow?: boolean }) {
    return this.attachCommands.attach(params, options)
  }

  async emulatorList(
    params: { worktree?: string } = {}
  ): Promise<{ sessions: EmulatorActiveSession[] }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    return { sessions: await bridge.listActiveSessions(worktreeId) }
  }

  async emulatorUnregisterActive(params: { worktree?: string }): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveCleanupBindingId(bridge, params)
    if (worktreeId) {
      bridge.unregisterActiveEmulator(worktreeId)
    }
    return RuntimeEmulatorCommands.OK
  }

  async emulatorListSimulators(_params: { worktree?: string } = {}): Promise<SimulatorDevice[]> {
    // Include shutdown simulators so pane auto-start can choose/boot one; devices are host-local.
    return listHostSimulators(this.host, () => this.requireEmulatorBridge())
  }

  async emulatorAvailability(_params: { worktree?: string } = {}): Promise<EmulatorAvailability> {
    return inspectHostEmulatorAvailability(this.host, () => this.requireEmulatorBridge())
  }

  async emulatorListDevices(_params: { worktree?: string } = {}): Promise<EmulatorDevice[]> {
    return listHostEmulatorDevices(this.host, () => this.requireEmulatorBridge())
  }

  private async resolveWorktreeId(worktree?: string): Promise<string | undefined> {
    return worktree ? await this.host.resolveEmulatorWorkspaceId(worktree) : undefined
  }

  private resolveCleanupBindingId(
    bridge: EmulatorBridge,
    params: Parameters<typeof resolveEmulatorCleanupBindingId>[2]
  ): Promise<string | undefined> {
    const resolve = (selector: string) => this.host.resolveEmulatorCleanupWorkspaceId(selector)
    return resolveEmulatorCleanupBindingId(resolve, bridge, params)
  }

  private async resolveBindingId(worktree?: string, pane?: string): Promise<string | undefined> {
    const worktreeId = await this.resolveWorktreeId(worktree)
    return worktreeId ? emulatorBindingKey(worktreeId, pane) : undefined
  }

  async emulatorInstall(
    params: EmulatorTargetParams & { path: string; reinstall?: boolean }
  ): Promise<{ ok: true }> {
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await this.requireEmulatorBridge().runCapability(
      'install',
      { device: params.device ?? params.emulator, worktreeId },
      (backend, device) => backend.installApp!(device, params.path, { reinstall: params.reinstall })
    )
    return RuntimeEmulatorCommands.OK
  }

  async emulatorLaunch(
    params: EmulatorTargetParams & { package: string; activity?: string }
  ): Promise<{ ok: true }> {
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await this.requireEmulatorBridge().runCapability(
      'launch',
      { device: params.device ?? params.emulator, worktreeId },
      (backend, device) => backend.launchApp!(device, params.package, params.activity)
    )
    return RuntimeEmulatorCommands.OK
  }

  async emulatorPermissions(
    params: EmulatorTargetParams & {
      op: 'grant' | 'revoke' | 'reset'
      package?: string
      permission?: string
    }
  ): Promise<{ ok: true }> {
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await this.requireEmulatorBridge().runCapability(
      'permissions',
      { device: params.device ?? params.emulator, worktreeId },
      (backend, device) =>
        backend.setPermission!(device, params.op, params.package ?? '', params.permission)
    )
    return RuntimeEmulatorCommands.OK
  }

  async emulatorAx(params: EmulatorTargetParams): Promise<unknown> {
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    return this.requireEmulatorBridge().accessibilityTree({
      device: params.device ?? params.emulator,
      worktreeId
    })
  }

  async emulatorLogcat(
    params: EmulatorTargetParams & { lines?: number; filters?: string[] }
  ): Promise<unknown> {
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    return this.requireEmulatorBridge().runCapability(
      'logcat',
      { device: params.device ?? params.emulator, worktreeId },
      (backend, device) => backend.logcat!(device, { lines: params.lines, filters: params.filters })
    )
  }

  async emulatorKill(
    params: EmulatorTargetParams & PaneParam
  ): Promise<{ ok: true; deviceUdid: string }> {
    const bridge = this.requireEmulatorBridge()
    // A pane kill stops only that pane's helper; an empty pane binding fails rather than fall back.
    const worktreeId = await this.resolveCleanupBindingId(bridge, params)
    const killedUdid = await bridge.kill(params.device ?? params.emulator, worktreeId)
    return { ok: true, deviceUdid: killedUdid }
  }

  async emulatorShutdown(params: {
    device?: string
    emulator?: string
    worktree?: string
    managedOnly?: boolean
    activeDevice?: string
    pane?: string
  }): Promise<{ ok: true; deviceUdid?: string }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveCleanupBindingId(bridge, params)
    if (params.managedOnly && worktreeId && !params.device && !params.emulator) {
      const active = bridge.getActiveForWorktree(worktreeId)
      if (params.activeDevice && active && active.deviceUdid !== params.activeDevice) {
        return { ok: true }
      }
      const shutdownUdid = await bridge.shutdownActiveManagedForWorktree(worktreeId)
      return { ok: true, deviceUdid: shutdownUdid ?? undefined }
    }
    const shutdownUdid = await bridge.shutdown(params.device ?? params.emulator, worktreeId)
    return { ok: true, deviceUdid: shutdownUdid }
  }

  // Shutdown may already have destroyed the window; send best-effort.
  private sendToRenderer(channel: string, payload: unknown): void {
    try {
      getRuntimeDesktopSurface().sendToWindow(
        this.host.getAuthoritativeWindowId(),
        channel,
        payload
      )
    } catch {}
  }

  // Match browser pane focus: never navigate to a different workspace.
  private notifyRendererEmulatorPaneFocus(worktreeId: string): void {
    this.sendToRenderer('emulator:pane-focus', { worktreeId })
  }

  async emulatorExecRaw(params: {
    command: string
    device?: string
    emulator?: string
    worktree?: string
  }): Promise<unknown> {
    return this.emulatorExec(params)
  }
}
