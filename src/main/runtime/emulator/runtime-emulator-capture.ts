import { EmulatorError } from '../../emulator/emulator-errors'
import { AndroidEmulatorBackend } from '../../emulator/backends/android-emulator-backend'
import { setConfiguredAndroidSdkPath } from '../../emulator/android/android-sdk-host-discovery'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import type { RuntimeEmulatorCommandHost } from './runtime-emulator-commands'
import type { EmulatorCaptureDevice } from '../../emulator/emulator-screen-capture'
import { captureSimulatorScreenshot } from '../../emulator/simctl-screen-capture'
import { captureAndroidScreenshot } from '../../emulator/android/android-screen-capture'
import { RuntimeEmulatorCaptureStore } from './runtime-emulator-capture-store'

export type EmulatorCaptureAction =
  | { action: 'screenshot' }
  | { action: 'read'; captureId: string; offset: number; length: number }

function captureScreenshot(device: EmulatorCaptureDevice): Promise<Buffer> {
  return device.kind === 'ios'
    ? captureSimulatorScreenshot(device.udid)
    : captureAndroidScreenshot(device.runner, device.sdk, device.udid)
}

/** Screenshots of the targeted device, held until the client pages them out. */
export class RuntimeEmulatorCapture {
  constructor(private readonly host: RuntimeEmulatorCommandHost) {}

  private readonly store = new RuntimeEmulatorCaptureStore()

  async run(params: { worktree?: string } & EmulatorCaptureAction): Promise<unknown> {
    switch (params.action) {
      case 'read':
        return this.store.readChunk(params.captureId, params.offset, params.length)
      case 'screenshot':
        return this.store.hold(await captureScreenshot(await this.resolveDevice(params.worktree)))
    }
  }

  // The pane captures the device active in its workspace, as rotate and home act on it.
  private async resolveDevice(worktree: string | undefined): Promise<EmulatorCaptureDevice> {
    const bridge = this.host.getEmulatorBridge()
    const workspaceId = worktree ? await this.host.resolveEmulatorWorkspaceId(worktree) : undefined
    const [session] = workspaceId && bridge ? await bridge.listActiveSessions(workspaceId) : []
    const backend = bridge?.listBackends().find((candidate) => candidate.kind === session?.backend)
    if (!workspaceId || !session || !backend) {
      throw new EmulatorError('emulator_no_active', emulatorFailureText('noSession'))
    }
    const udid = await backend.resolveDeviceId(session.deviceUdid)
    if (!(backend instanceof AndroidEmulatorBackend)) {
      return { kind: 'ios', udid }
    }
    setConfiguredAndroidSdkPath(this.host.getSettings().androidSdkPath ?? null)
    return { kind: 'android', udid, ...backend.captureTools() }
  }
}
