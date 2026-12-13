import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  track: vi.fn(),
  isTelemetryEnabled: vi.fn(() => true),
  runProcess: vi.fn()
}))

vi.mock('./client', () => ({ track: mocks.track, isTelemetryEnabled: mocks.isTelemetryEnabled }))
vi.mock('@orca/process-host', () => ({ runProcess: mocks.runProcess }))

import {
  resetHelperHealthForTests,
  startHelperHealthProbe,
  watchHelperReadyMessage
} from './bun-aot-runtime-health'

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('bun_aot_runtime_health', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    resetHelperHealthForTests()
    mocks.isTelemetryEnabled.mockReturnValue(true)
    mocks.track.mockReset()
    mocks.track.mockReturnValue(true)
    mocks.runProcess.mockResolvedValue({ code: 0, stdout: ' 51200\n' })
    // RSS sampling calls ps only off Windows; pin the host so those assertions are stable.
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('reports ready_ms, one rss sample, runtime mode and role', async () => {
    vi.useFakeTimers()
    const probe = startHelperHealthProbe('scanner', true)
    vi.advanceTimersByTime(250)
    probe.markReady(4242)
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.runProcess).toHaveBeenCalledWith(
      expect.objectContaining({ program: 'ps', args: ['-o', 'rss=', '-p', '4242'] })
    )
    expect(mocks.track).toHaveBeenCalledWith('bun_aot_runtime_health', {
      runtime_mode: 'bun_aot',
      child_role: 'scanner',
      ready_ms: 250,
      rss_mb: 50
    })
  })

  it('labels Electron/Node helpers and omits rss_mb when the sample fails', async () => {
    mocks.runProcess.mockRejectedValue(new Error('ps missing'))
    startHelperHealthProbe('backend', false).markReady(1)
    await flush()
    expect(mocks.track).toHaveBeenCalledWith(
      'bun_aot_runtime_health',
      expect.objectContaining({ runtime_mode: 'electron_node', child_role: 'backend' })
    )
    expect(mocks.track.mock.calls[0][1]).not.toHaveProperty('rss_mb')
  })

  it('emits nothing and samples nothing when telemetry is off', async () => {
    mocks.isTelemetryEnabled.mockReturnValue(false)
    startHelperHealthProbe('daemon', true).markReady(1)
    await flush()
    expect(mocks.runProcess).not.toHaveBeenCalled()
    expect(mocks.track).not.toHaveBeenCalled()
  })

  it('reports each role and mode once per session', async () => {
    startHelperHealthProbe('daemon', true).markReady(1)
    startHelperHealthProbe('daemon', true).markReady(1)
    const probe = startHelperHealthProbe('daemon', false)
    probe.markReady(1)
    probe.markReady(1)
    await flush()
    startHelperHealthProbe('daemon', true).markReady(2)
    startHelperHealthProbe('daemon', false).markReady(2)
    await flush()
    expect(mocks.track).toHaveBeenCalledTimes(2)
  })

  it('lets the role report again when track rejects the sample', async () => {
    mocks.track.mockReturnValueOnce(false)
    startHelperHealthProbe('scanner', true).markReady(7)
    await flush()
    startHelperHealthProbe('scanner', true).markReady(7)
    await flush()
    expect(mocks.track).toHaveBeenCalledTimes(2)
  })

  it('omits rss_mb and does not run ps on Windows', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    startHelperHealthProbe('scanner', true).markReady(4242)
    await flush()
    expect(mocks.runProcess).not.toHaveBeenCalled()
    expect(mocks.track).toHaveBeenCalledWith(
      'bun_aot_runtime_health',
      expect.objectContaining({ runtime_mode: 'bun_aot', child_role: 'scanner' })
    )
    expect(mocks.track.mock.calls[0][1]).not.toHaveProperty('rss_mb')
  })

  it('marks ready from an IPC ready message, preferring the message pid', async () => {
    const child = Object.assign(new EventEmitter(), { pid: 10 })
    watchHelperReadyMessage(child, startHelperHealthProbe('daemon', true))
    child.emit('message', { type: 'other' })
    expect(mocks.track).not.toHaveBeenCalled()
    child.emit('message', { type: 'ready', pid: 20 })
    await flush()
    expect(mocks.runProcess).toHaveBeenCalledWith(
      expect.objectContaining({ args: ['-o', 'rss=', '-p', '20'] })
    )
    expect(mocks.track).toHaveBeenCalledTimes(1)
  })
})
