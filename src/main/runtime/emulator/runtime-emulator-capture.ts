import { EmulatorError } from '../../emulator/emulator-errors'
import { AndroidEmulatorBackend } from '../../emulator/backends/android-emulator-backend'
import { setConfiguredAndroidSdkPath } from '../../emulator/android/android-sdk-host-discovery'
import { emulatorFailureText } from '../../../shared/emulator/emulator-failure-copy'
import type { RuntimeEmulatorCommandHost } from './runtime-emulator-commands'
import type {
  EmulatorCaptureDevice,
  EmulatorScreenRecording
} from '../../emulator/emulator-screen-capture'
import {
  captureSimulatorScreenshot,
  startSimulatorScreenRecording
} from '../../emulator/simctl-screen-capture'
import {
  captureAndroidScreenshot,
  startAndroidScreenRecording
} from '../../emulator/android/android-screen-capture'
import { RuntimeEmulatorCaptureStore } from './runtime-emulator-capture-store'

export type EmulatorCaptureAction =
  | { action: 'screenshot' | 'recordStatus' | 'recordStart' | 'recordStop' }
  | { action: 'read'; captureId: string; offset: number; length: number }

type RecordingEntry = { recording: EmulatorScreenRecording; ended: boolean }

function captureScreenshot(device: EmulatorCaptureDevice): Promise<Buffer> {
  return device.kind === 'ios'
    ? captureSimulatorScreenshot(device.udid)
    : captureAndroidScreenshot(device.runner, device.sdk, device.udid)
}

function startRecording(device: EmulatorCaptureDevice): Promise<EmulatorScreenRecording> {
  return device.kind === 'ios'
    ? startSimulatorScreenRecording(device.udid)
    : startAndroidScreenRecording(device.runner, device.sdk, device.udid, device.sleep)
}

/** Screenshots and recordings of the targeted device, held until the client pages them out. */
export class RuntimeEmulatorCapture {
  constructor(private readonly host: RuntimeEmulatorCommandHost) {}

  private readonly store = new RuntimeEmulatorCaptureStore()
  // One recording per device, keyed by backend and resolved device id.
  private readonly recordings = new Map<string, RecordingEntry>()
  private readonly starting = new Set<string>()

  async run(params: { worktree?: string } & EmulatorCaptureAction): Promise<unknown> {
    if (params.action === 'read') {
      return this.store.readChunk(params.captureId, params.offset, params.length)
    }
    const device = await this.resolveDevice(params.worktree)
    const key = `${device.kind}:${device.udid}`
    switch (params.action) {
      case 'screenshot':
        return this.store.hold(await captureScreenshot(device))
      case 'recordStatus': {
        const entry = this.recordings.get(key)
        return { startedAt: entry && !entry.ended ? entry.recording.startedAt : null }
      }
      case 'recordStart':
        return this.start(key, device)
      case 'recordStop':
        return this.stop(key)
    }
  }

  // The pane captures the device active in its workspace, as rotate and home act on it.
  private async resolveDevice(worktree: string | undefined): Promise<EmulatorCaptureDevice> {
    const bridge = this.host.getEmulatorBridge()
    const worktreeId = worktree ? await this.host.resolveEmulatorWorkspaceId(worktree) : undefined
    const [session] = worktreeId && bridge ? await bridge.listActiveSessions(worktreeId) : []
    const backend = bridge?.listBackends().find((candidate) => candidate.kind === session?.backend)
    if (!session || !backend) {
      throw new EmulatorError('emulator_no_active', emulatorFailureText('noSession'))
    }
    const udid = await backend.resolveDeviceId(session.deviceUdid)
    if (!(backend instanceof AndroidEmulatorBackend)) {
      return { kind: 'ios', udid }
    }
    setConfiguredAndroidSdkPath(this.host.getSettings().androidSdkPath ?? null)
    return { kind: 'android', udid, ...backend.captureTools() }
  }

  private async start(key: string, device: EmulatorCaptureDevice): Promise<{ startedAt: number }> {
    const existing = this.recordings.get(key)
    if (this.starting.has(key) || (existing && !existing.ended)) {
      throw new EmulatorError('emulator_error', 'This emulator is already recording.')
    }
    if (existing) {
      this.recordings.delete(key)
      await existing.recording.discard().catch(() => {})
    }
    this.starting.add(key)
    try {
      const recording = await startRecording(device)
      const entry: RecordingEntry = { recording, ended: false }
      this.recordings.set(key, entry)
      // A recorder that ends on its own keeps its entry so stop can still collect the movie.
      void recording.ended.then(() => {
        entry.ended = true
      })
      return { startedAt: recording.startedAt }
    } finally {
      this.starting.delete(key)
    }
  }

  private async stop(key: string): Promise<unknown> {
    const entry = this.recordings.get(key)
    if (!entry) {
      throw new EmulatorError('emulator_error', 'This emulator is not recording.')
    }
    this.recordings.delete(key)
    const durationMs = Date.now() - entry.recording.startedAt
    return { ...this.store.hold(await entry.recording.stop()), durationMs }
  }
}
