import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import type { EmulatorScreenRecording } from '../../emulator/emulator-screen-capture'
import type { RuntimeEmulatorCommandHost } from './runtime-emulator-commands'
import { RuntimeEmulatorCapture } from './runtime-emulator-capture'

const startSimulatorScreenRecording = vi.fn<(udid: string) => Promise<EmulatorScreenRecording>>()
vi.mock('../../emulator/simctl-screen-capture', () => ({
  captureSimulatorScreenshot: vi.fn(),
  startSimulatorScreenRecording: (udid: string) => startSimulatorScreenRecording(udid)
}))

function fakeRecording(stopResults: (Buffer | Error)[]) {
  let end = (): void => {}
  const ended = new Promise<void>((resolve) => {
    end = resolve
  })
  const discard = vi.fn(async () => {})
  const recording: EmulatorScreenRecording = {
    startedAt: 1_000,
    ended,
    stop: async () => {
      const next = stopResults.shift()
      if (!next || next instanceof Error) {
        throw next ?? new Error('no more stops')
      }
      return next
    },
    discard
  }
  return { recording, discard, end }
}

function captureFor() {
  let sessionActive = true
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fake of only the bridge calls capture makes.
  const bridge = {
    listActiveSessions: async () =>
      sessionActive ? [{ backend: 'ios', deviceUdid: 'SIM-1' }] : [],
    listBackends: () => [{ kind: 'ios', resolveDeviceId: async (udid: string) => udid }]
  } as unknown as EmulatorBridge
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fake of only the host calls capture makes.
  const host = {
    getEmulatorBridge: () => bridge,
    resolveEmulatorWorkspaceId: async (selector: string) => selector,
    getSettings: () => ({})
  } as unknown as RuntimeEmulatorCommandHost
  return {
    capture: new RuntimeEmulatorCapture(host),
    endSession: () => {
      sessionActive = false
    }
  }
}

describe('RuntimeEmulatorCapture recordings', () => {
  beforeEach(() => startSimulatorScreenRecording.mockReset())

  it('keeps a recording whose stop failed so a retry can save it', async () => {
    const fake = fakeRecording([new Error('pull failed'), Buffer.from('movie')])
    startSimulatorScreenRecording.mockResolvedValue(fake.recording)
    const { capture } = captureFor()

    await capture.run({ worktree: 'wt', action: 'recordStart' })
    await expect(capture.run({ worktree: 'wt', action: 'recordStop' })).rejects.toThrow()
    await expect(capture.run({ worktree: 'wt', action: 'recordStatus' })).resolves.toEqual({
      startedAt: 1_000,
      endedAt: null
    })
    await expect(capture.run({ worktree: 'wt', action: 'recordStop' })).resolves.toMatchObject({
      byteLength: 5
    })
    await expect(capture.run({ worktree: 'wt', action: 'recordStatus' })).resolves.toEqual({
      startedAt: null,
      endedAt: null
    })
  })

  it('does not discard an unsaved recording that ended on its own', async () => {
    const fake = fakeRecording([Buffer.from('movie')])
    startSimulatorScreenRecording.mockResolvedValue(fake.recording)
    const { capture } = captureFor()

    await capture.run({ worktree: 'wt', action: 'recordStart' })
    fake.end()
    await fake.recording.ended
    const status = await capture.run({ worktree: 'wt', action: 'recordStatus' })
    expect(status).toMatchObject({ startedAt: 1_000, endedAt: expect.any(Number) })

    await expect(capture.run({ worktree: 'wt', action: 'recordStart' })).rejects.toThrow(
      'ended on its own'
    )
    expect(fake.discard).not.toHaveBeenCalled()
    await expect(capture.run({ worktree: 'wt', action: 'recordStop' })).resolves.toMatchObject({
      byteLength: 5
    })
  })

  it('stops and saves a recording after its session ended', async () => {
    const fake = fakeRecording([Buffer.from('movie')])
    startSimulatorScreenRecording.mockResolvedValue(fake.recording)
    const { capture, endSession } = captureFor()

    await capture.run({ worktree: 'wt', action: 'recordStart' })
    endSession()

    await expect(capture.run({ worktree: 'wt', action: 'recordStop' })).resolves.toMatchObject({
      byteLength: 5
    })
    await expect(capture.run({ worktree: 'wt', action: 'recordStop' })).rejects.toThrow('emulator')
  })

  it('rejects a second stop while the first is still saving', async () => {
    let finishStop = (_bytes: Buffer): void => {}
    const fake = fakeRecording([])
    fake.recording.stop = () =>
      new Promise((resolve) => {
        finishStop = resolve
      })
    startSimulatorScreenRecording.mockResolvedValue(fake.recording)
    const { capture } = captureFor()

    await capture.run({ worktree: 'wt', action: 'recordStart' })
    const first = capture.run({ worktree: 'wt', action: 'recordStop' })
    await expect(capture.run({ worktree: 'wt', action: 'recordStop' })).rejects.toThrow(
      'already being saved'
    )
    finishStop(Buffer.from('movie'))
    await expect(first).resolves.toMatchObject({ byteLength: 5 })
  })
})
