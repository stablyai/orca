import type { AndroidReverseParams } from '../../../shared/rpc-contract/emulator/android-reverse-params'
import { EmulatorError } from '../../emulator/emulator-errors'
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
import type { AxOrientation } from '../../emulator/serve-sim-ax-normalization'
import type { EmulatorGesturePoint } from '../../emulator/emulator-gesture-sender'
import { assertWorktreeInputNotShadowedByDeviceHub } from '../../emulator/emulator-pane-input-check'
import type { EmulatorActiveSession } from '../../emulator/emulator-types'
import type { SimulatorDevice } from '../../emulator/simctl-simulator-devices'
import type { EmulatorDevice } from '../../emulator/backends/emulator-backend'
import type { EmulatorTabRow } from '../../../shared/emulator/emulator-tab-contracts'
import { RuntimeEmulatorTabCommands } from './runtime-emulator-tab-commands'
import {
  notifyEmulatorAutoAttach,
  notifyEmulatorPaneFocus,
  notifyEmulatorSessionEnded
} from './runtime-emulator-renderer-notices'
import {
  RuntimeEmulatorDeviceActions,
  type EmulatorTargetParams
} from './runtime-emulator-device-actions'
import {
  isNonOwnerManagedEmulatorShutdown,
  type RuntimeEmulatorCommandHost
} from './runtime-emulator-command-host'
import { SimulatorInputRepair, type SimulatorRepairParams } from './simulator-input-repair'

export type { RuntimeEmulatorCommandHost } from './runtime-emulator-command-host'

export class RuntimeEmulatorCommands extends RuntimeEmulatorDeviceActions {
  private readonly attachCommands: RuntimeEmulatorAttach
  private readonly tabCommands: RuntimeEmulatorTabCommands
  private readonly inputRepair = new SimulatorInputRepair((ended) =>
    notifyEmulatorSessionEnded(this.host, ended, false)
  )
  constructor(host: RuntimeEmulatorCommandHost) {
    super(host)
    this.tabCommands = new RuntimeEmulatorTabCommands(host)
    this.attachCommands = new RuntimeEmulatorAttach(
      host,
      () => this.requireEmulatorBridge(),
      (worktreeId, info, focus, openTab = true, split) => {
        notifyEmulatorAutoAttach(host, worktreeId, info, openTab, split)
        if (focus) {
          notifyEmulatorPaneFocus(host, worktreeId)
        }
      }
    )
  }

  // RPC must serialize result; undefined would omit it and fail CLI schema validation.
  private static readonly OK = { ok: true as const }

  async emulatorTap(
    params: EmulatorTargetParams & { x: number; y: number; axOrientation?: AxOrientation }
  ): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    const target = { device: params.device ?? params.emulator, worktreeId }
    await bridge.tap(params.x, params.y, target, params.axOrientation)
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

  async emulatorType(params: {
    text: string
    paste?: boolean
    sensitive?: boolean
    device?: string
    emulator?: string
    worktree?: string
  }): Promise<{ ok: true }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    const target = { device: params.device ?? params.emulator, worktreeId }
    await bridge.type(params.text, target, params.paste === true, params.sensitive === true)
    return RuntimeEmulatorCommands.OK
  }

  async emulatorKey(params: EmulatorTargetParams & { key: string }): Promise<{ ok: true }> {
    const key = normalizeEmulatorKeyName(params.key)
    if (!key) {
      throw new EmulatorError('emulator_error', unknownEmulatorKeyMessage(params.key))
    }
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await bridge.key(key, { device: params.device ?? params.emulator, worktreeId })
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

  async emulatorRepairInput(params: SimulatorRepairParams): Promise<{ reconnect: boolean }> {
    const bridge = this.requireEmulatorBridge()
    return this.inputRepair.repair(bridge, await this.resolveWorktreeId(params.worktree), params)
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

  private async resolveCleanupWorktreeId(worktree?: string): Promise<string | undefined> {
    return worktree ? await this.host.resolveEmulatorCleanupWorkspaceId(worktree) : undefined
  }

  async emulatorAndroidReverse(params: AndroidReverseParams) {
    return this.requireEmulatorBridge().androidBackend.reversePort(params)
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
    closeTab?: boolean
  }): Promise<{ ok: true; deviceUdid: string; closedTabs?: string[] }> {
    const bridge = this.requireEmulatorBridge()
    const worktreeId = await this.resolveCleanupWorktreeId(params.worktree)
    const device = params.device ?? params.emulator
    if (params.closeTab) {
      this.tabCommands.assertNonePinned(await bridge.worktreesUsing({ device, worktreeId }))
    }
    const ended = await bridge.kill(device, worktreeId)
    notifyEmulatorSessionEnded(this.host, ended, false)
    return {
      ok: true,
      deviceUdid: ended.deviceUdid,
      ...(await this.tabCommands.closeEnded(params, ended))
    }
  }

  async emulatorShutdown(
    params: {
      device?: string
      emulator?: string
      worktree?: string
      managedOnly?: boolean
      activeDevice?: string
      closeTab?: boolean
    },
    options?: { callerWindowKey?: string }
  ): Promise<{ ok: true; deviceUdid?: string; closedTabs?: string[] }> {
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
    const device = params.device ?? params.emulator
    if (params.closeTab) {
      this.tabCommands.assertNonePinned(await bridge.worktreesUsing({ device, worktreeId }))
    }
    const ended = await bridge.shutdown(device, worktreeId)
    notifyEmulatorSessionEnded(this.host, ended, true)
    return {
      ok: true,
      deviceUdid: ended.deviceUdid,
      ...(await this.tabCommands.closeEnded(params, ended))
    }
  }

  async emulatorListTabs(params: { worktree?: string } = {}): Promise<{ tabs: EmulatorTabRow[] }> {
    return this.tabCommands.list(await this.resolveCleanupWorktreeId(params.worktree))
  }

  /** Closes the tabs only; EmulatorViewers then ends the sessions no other viewer watches. */
  async emulatorCloseTab(params: { worktree?: string; tab?: string }) {
    return this.tabCommands.close(await this.resolveCleanupWorktreeId(params.worktree), params.tab)
  }
  async emulatorExecRaw(params: EmulatorTargetParams & { command: string }): Promise<unknown> {
    return this.emulatorExec(params)
  }
}
