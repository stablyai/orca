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

type RecordingEntry = {
  recording: EmulatorScreenRecording
  workspaceId: string
  endedAt: number | null
  /** Set once a stop fails, so a new recording may then replace this one. */
  stopFailed: boolean
}

export type EmulatorRecordingStatus = { startedAt: number | null; endedAt: number | null }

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
  private readonly stopping = new Set<string>()

  async run(params: { worktree?: string } & EmulatorCaptureAction): Promise<unknown> {
    switch (params.action) {
      case 'read':
        return this.store.readChunk(params.captureId, params.offset, params.length)
      case 'recordStatus':
        return this.status(await this.resolveRecordingKey(params.worktree))
      case 'recordStop':
        return this.stop(await this.resolveRecordingKey(params.worktree))
      case 'screenshot': {
        const { device } = await this.resolveDevice(params.worktree)
        return this.store.hold(await captureScreenshot(device))
      }
      case 'recordStart': {
        const { device, workspaceId } = await this.resolveDevice(params.worktree)
        return this.start(deviceKey(device), device, workspaceId)
      }
    }
  }

  // The pane captures the device active in its workspace, as rotate and home act on it.
  private async resolveDevice(
    worktree: string | undefined
  ): Promise<{ device: EmulatorCaptureDevice; workspaceId: string }> {
    const bridge = this.host.getEmulatorBridge()
    const workspaceId = worktree ? await this.host.resolveEmulatorWorkspaceId(worktree) : undefined
    const [session] = workspaceId && bridge ? await bridge.listActiveSessions(workspaceId) : []
    const backend = bridge?.listBackends().find((candidate) => candidate.kind === session?.backend)
    if (!workspaceId || !session || !backend) {
      throw new EmulatorError('emulator_no_active', emulatorFailureText('noSession'))
    }
    const udid = await backend.resolveDeviceId(session.deviceUdid)
    if (!(backend instanceof AndroidEmulatorBackend)) {
      return { device: { kind: 'ios', udid }, workspaceId }
    }
    setConfiguredAndroidSdkPath(this.host.getSettings().androidSdkPath ?? null)
    return { device: { kind: 'android', udid, ...backend.captureTools() }, workspaceId }
  }

  // A recording outlives its session, so it can still be found, stopped and saved after it ends.
  private async resolveRecordingKey(worktree: string | undefined): Promise<string> {
    try {
      return deviceKey((await this.resolveDevice(worktree)).device)
    } catch (error) {
      if (!(error instanceof EmulatorError) || error.code !== 'emulator_no_active' || !worktree) {
        throw error
      }
      const workspaceId = await this.host.resolveEmulatorWorkspaceId(worktree)
      for (const [key, entry] of this.recordings) {
        if (entry.workspaceId === workspaceId) {
          return key
        }
      }
      throw error
    }
  }

  private status(key: string): EmulatorRecordingStatus {
    const entry = this.recordings.get(key)
    return { startedAt: entry?.recording.startedAt ?? null, endedAt: entry?.endedAt ?? null }
  }

  private async start(
    key: string,
    device: EmulatorCaptureDevice,
    workspaceId: string
  ): Promise<{ startedAt: number }> {
    const existing = this.recordings.get(key)
    if (this.starting.has(key) || this.stopping.has(key) || (existing && !existing.endedAt)) {
      throw new EmulatorError('emulator_error', 'This emulator is already recording.')
    }
    // A recording that ended on its own is still unsaved; drop it only once saving it has failed.
    if (existing && !existing.stopFailed) {
      throw new EmulatorError(
        'emulator_error',
        'The last recording ended on its own. Stop it to save it before recording again.'
      )
    }
    if (existing) {
      this.recordings.delete(key)
      await existing.recording.discard().catch(() => {})
    }
    this.starting.add(key)
    try {
      const recording = await startRecording(device)
      const entry: RecordingEntry = { recording, workspaceId, endedAt: null, stopFailed: false }
      this.recordings.set(key, entry)
      // A recorder that ends on its own keeps its entry so stop can still collect the movie.
      void recording.ended.then(() => {
        entry.endedAt ??= Date.now()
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
    if (this.stopping.has(key)) {
      throw new EmulatorError('emulator_error', 'This recording is already being saved.')
    }
    this.stopping.add(key)
    try {
      const bytes = await entry.recording.stop()
      // Forget the recording only once its movie is collected, so a failed stop can be retried.
      this.recordings.delete(key)
      const durationMs = (entry.endedAt ?? Date.now()) - entry.recording.startedAt
      return { ...this.store.hold(bytes), durationMs }
    } catch (error) {
      entry.stopFailed = true
      throw error
    } finally {
      this.stopping.delete(key)
    }
  }
}

function deviceKey(device: EmulatorCaptureDevice): string {
  return `${device.kind}:${device.udid}`
}
