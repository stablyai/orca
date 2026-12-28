import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import { EmulatorError } from '../../emulator/emulator-errors'
import { setConfiguredAndroidSdkPath } from '../../emulator/android/android-sdk-host-discovery'
import { setConfiguredSimulatorBootCommand } from '../../emulator/simulator-boot-command'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import type { EmulatorAddedFile } from '../../../shared/emulator/emulator-added-file'
import type {
  EmulatorCaptureChunk,
  EmulatorCaptureHandle
} from '../../../shared/emulator/emulator-capture'
import { EmulatorCaptureStore } from './emulator-capture-store'
import type { RuntimeEmulatorCommandHost } from './runtime-emulator-command-host'
import {
  runSimulatorKeyboardAction,
  type SimulatorKeyboardParams
} from './runtime-simulator-keyboard'

export type EmulatorTargetParams = { device?: string; emulator?: string; worktree?: string }

/** Target lookup for every emulator command, and the device actions the pane or CLI asks for. */
export class RuntimeEmulatorDeviceActions {
  private readonly captures = new EmulatorCaptureStore()
  constructor(protected readonly host: RuntimeEmulatorCommandHost) {}

  protected requireEmulatorBridge(): EmulatorBridge {
    const bridge = this.host.getEmulatorBridge()
    if (!bridge) {
      throw new EmulatorError('emulator_no_active', emulatorFailureText('noSession'))
    }
    const settings = this.host.getSettings()
    setConfiguredAndroidSdkPath(settings.androidSdkPath ?? null)
    setConfiguredSimulatorBootCommand(settings.iosSimulatorBootCommand)
    return bridge
  }

  protected async resolveWorktreeId(worktree?: string): Promise<string | undefined> {
    return worktree ? await this.host.resolveEmulatorWorkspaceId(worktree) : undefined
  }

  async emulatorKeyboard(
    params: SimulatorKeyboardParams
  ): Promise<{ hardwareKeyboard: boolean | null }> {
    const bridge = this.requireEmulatorBridge()
    return runSimulatorKeyboardAction(bridge, await this.resolveWorktreeId(params.worktree), params)
  }

  async emulatorAddFile(
    params: EmulatorTargetParams & { path: string }
  ): Promise<EmulatorAddedFile> {
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    return this.requireEmulatorBridge().runCapability(
      'install',
      { device: params.device ?? params.emulator, worktreeId },
      (backend, device) => backend.addFile(device, params.path)
    )
  }

  async emulatorOpenUrl(params: EmulatorTargetParams & { url: string }): Promise<{ ok: true }> {
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    await this.requireEmulatorBridge().runCapability(
      'openUrl',
      { device: params.device ?? params.emulator, worktreeId },
      (backend, device) => backend.openUrl!(device, params.url)
    )
    return { ok: true }
  }

  async emulatorScreenshot(params: EmulatorTargetParams): Promise<EmulatorCaptureHandle> {
    const worktreeId = await this.resolveWorktreeId(params.worktree)
    return this.captures.hold(
      await this.requireEmulatorBridge().runCapability(
        'screenshot',
        { device: params.device ?? params.emulator, worktreeId },
        (backend, device) => backend.screenshot!(device)
      )
    )
  }

  async emulatorReadCapture(params: {
    captureId: string
    offset: number
    length: number
  }): Promise<EmulatorCaptureChunk> {
    return this.captures.readChunk(params.captureId, params.offset, params.length)
  }
}
