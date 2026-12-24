import type { EmulatorBridge, EmulatorEndedSession } from '../../emulator/emulator-bridge'
import { EmulatorError } from '../../emulator/emulator-errors'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import {
  normalizeEmulatorKeyName,
  unknownEmulatorKeyMessage
} from '../../../shared/emulator/emulator-key-name'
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
import type { EmulatorActiveSession, EmulatorSessionInfo } from '../../emulator/emulator-types'
import type { SimulatorDevice } from '../../emulator/simctl-simulator-devices'
import type { EmulatorDevice } from '../../emulator/backends/emulator-backend'
import {
  isNonOwnerManagedEmulatorShutdown,
  sendEmulatorRendererFallback,
  type RuntimeEmulatorCommandHost
} from './runtime-emulator-command-host'

export type { RuntimeEmulatorCommandHost } from './runtime-emulator-command-host'

type EmulatorTargetParams = { device?: string; emulator?: string; worktree?: string }

export class RuntimeEmulatorCommands {
  private readonly attachCommands: RuntimeEmulatorAttach
  constructor(private readonly host: RuntimeEmulatorCommandHost) {
    this.attachCommands = new RuntimeEmulatorAttach(
      host,
      () => this.requireEmulatorBridge(),
      (worktreeId, info, focus, openTab = true) => {
        this.notifyRendererEmulatorAutoAttach(worktreeId, info, openTab)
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
    params: EmulatorTargetParams & { x: number; y: number }
  ): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await bridge.tap(params.x, params.y, { device: params.device ?? params.emulator, worktreeId })
    return RuntimeEmulatorCommands.OK
  }

  async emulatorGesture(
    params: EmulatorTargetParams & { points: EmulatorGesturePoint[] }
  ): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await bridge.gesture(params.points, { device: params.device ?? params.emulator, worktreeId })
    return RuntimeEmulatorCommands.OK
  }

  async emulatorType(
    params: EmulatorTargetParams & { text: string; paste?: boolean; sensitive?: boolean }
  ): Promise<{ ok: true; deviceUdid?: string }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    const target = { device: params.device ?? params.emulator, worktreeId }
    const deviceUdid = await bridge.type(params.text, target, params)
    return { ok: true, deviceUdid }
  }

  async emulatorKey(params: EmulatorTargetParams & { key: string }): Promise<{ ok: true }> {
    const key = normalizeEmulatorKeyName(params.key)
    if (!key) {
      throw new EmulatorError('emulator_error', unknownEmulatorKeyMessage(params.key))
    }
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    const target = { device: params.device ?? params.emulator, worktreeId }
    await this.requireEmulatorBridge().key(key, target)
    return RuntimeEmulatorCommands.OK
  }

  async emulatorButton(params: EmulatorTargetParams & { name: string }): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await bridge.button(params.name, { device: params.device ?? params.emulator, worktreeId })
    return RuntimeEmulatorCommands.OK
  }

  async emulatorRotate(
    params: EmulatorTargetParams & { orientation: string }
  ): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await bridge.rotate(params.orientation, {
      device: params.device ?? params.emulator,
      worktreeId
    })
    return RuntimeEmulatorCommands.OK
  }

  // The pane sends physical keys only once the simulator's hardware layout matches the Mac's.
  async emulatorSyncKeyboardLayout(params: {
    worktree?: string
  }): Promise<{ physicalKeys: boolean }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    return { physicalKeys: await bridge.syncKeyboardLayout({ worktreeId }) }
  }

  // Pane touches skip main, so the pane asks whether the active simulator still accepts input.
  async emulatorCheckInput(params: { worktree?: string }): Promise<{ ok: true }> {
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await assertWorktreeInputNotShadowedByDeviceHub(this.requireEmulatorBridge(), worktreeId)
    return RuntimeEmulatorCommands.OK
  }

  async emulatorExec(params: EmulatorTargetParams & { command: string }): Promise<unknown> {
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
    const worktreeId = await this.resolveCleanupWorktreeId(params.worktree)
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

  private async resolveCleanupWorktreeId(worktree?: string): Promise<string | undefined> {
    return worktree ? await this.host.resolveEmulatorCleanupWorkspaceId(worktree) : undefined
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

  async emulatorKill(params: {
    device?: string
    emulator?: string
    worktree?: string
  }): Promise<{ ok: true; deviceUdid: string }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveCleanupWorktreeId(params.worktree)
    const ended = await bridge.kill(params.device ?? params.emulator, worktreeId)
    this.notifyRendererEmulatorSessionEnded(ended, false)
    return { ok: true, deviceUdid: ended.deviceUdid }
  }

  async emulatorShutdown(
    params: {
      device?: string
      emulator?: string
      worktree?: string
      managedOnly?: boolean
      activeDevice?: string
    },
    options?: { callerWindowKey?: string }
  ): Promise<{ ok: true; deviceUdid?: string }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveCleanupWorktreeId(params.worktree)
    if (params.managedOnly && worktreeId && !params.device && !params.emulator) {
      if (isNonOwnerManagedEmulatorShutdown(this.host, worktreeId, options?.callerWindowKey)) {
        return { ok: true }
      }
      const active = bridge.getActiveForWorktree(worktreeId)
      if (params.activeDevice && active && active.deviceUdid !== params.activeDevice) {
        return { ok: true }
      }
      const shutdownUdid = await bridge.shutdownActiveManagedForWorktree(worktreeId)
      return { ok: true, deviceUdid: shutdownUdid ?? undefined }
    }
    const ended = await bridge.shutdown(params.device ?? params.emulator, worktreeId)
    this.notifyRendererEmulatorSessionEnded(ended, true)
    return { ok: true, deviceUdid: ended.deviceUdid }
  }

  // A pane hears only its own Shut down; a CLI shutdown or kill must tell it too.
  private notifyRendererEmulatorSessionEnded(
    { deviceUdid, worktreeIds }: EmulatorEndedSession,
    deviceStopped: boolean
  ): void {
    for (const worktreeId of worktreeIds) {
      if (!this.host.notifyEmulatorSessionEnded?.(worktreeId, deviceUdid, deviceStopped)) {
        sendEmulatorRendererFallback(this.host, 'emulator:session-ended', {
          worktreeId,
          deviceUdid,
          deviceStopped
        })
      }
    }
  }

  // Match browser pane focus: never navigate to a different workspace.
  private notifyRendererEmulatorPaneFocus(worktreeId: string): void {
    if (!this.host.notifyEmulatorPaneFocus?.(worktreeId)) {
      sendEmulatorRendererFallback(this.host, 'emulator:pane-focus', { worktreeId })
    }
  }

  private notifyRendererEmulatorAutoAttach(
    worktreeId: string,
    info: EmulatorSessionInfo,
    openTab = true
  ): void {
    const shown = openTab ? {} : { openTab }
    const handled = openTab
      ? this.host.notifyEmulatorAutoAttach?.(worktreeId, info)
      : this.host.notifyEmulatorAutoAttach?.(worktreeId, info, openTab)
    if (!handled) {
      sendEmulatorRendererFallback(this.host, 'ui:emulatorAutoAttach', {
        worktreeId,
        info,
        ...shown
      })
    }
  }
  async emulatorExecRaw(params: EmulatorTargetParams & { command: string }): Promise<unknown> {
    return this.emulatorExec(params)
  }
}
