import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentBrowserRecordingKeepalive,
  RECORDING_KEEPALIVE_LIMIT_MS
} from './agent-browser-recording-keepalive'

const IDLE_MS = 10 * 60_000
const MARGIN_MS = 60_000
const SESSION = 'orca-tab-page-1'

function setup(options: { idleTimeoutMs?: number | null; ping?: () => Promise<void> } = {}) {
  const clock: { lastCommandAt: number | undefined } = { lastCommandAt: Date.now() }
  const ping = vi.fn(async () => {
    clock.lastCommandAt = Date.now()
    await options.ping?.()
  })
  const keepalive = new AgentBrowserRecordingKeepalive({
    idleTimeoutMs: options.idleTimeoutMs === undefined ? IDLE_MS : options.idleTimeoutMs,
    lastCommandAt: () => clock.lastCommandAt,
    ping
  })
  return { keepalive, ping, clock }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('AgentBrowserRecordingKeepalive', () => {
  it('pings an idle take before the daemon would retire, and keeps doing so', async () => {
    const { keepalive, ping } = setup()
    keepalive.noteCommand(SESSION, ['record', 'start', '/tmp/run.webm'], true)

    await vi.advanceTimersByTimeAsync(IDLE_MS - MARGIN_MS - 1)
    expect(ping).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(ping).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(IDLE_MS - MARGIN_MS)
    expect(ping).toHaveBeenCalledTimes(2)
  })

  it('waits longer when a command already reset the idle timer', async () => {
    const { keepalive, ping, clock } = setup()
    keepalive.noteCommand(SESSION, ['record', 'start', '/tmp/run.webm'], true)

    await vi.advanceTimersByTimeAsync(5 * 60_000)
    clock.lastCommandAt = Date.now()
    await vi.advanceTimersByTimeAsync(IDLE_MS - MARGIN_MS - 1)
    expect(ping).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(ping).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a saved take', true],
    ['a failed stop', false]
  ])('stops after %s', async (_name, ok) => {
    const { keepalive, ping } = setup()
    keepalive.noteCommand(SESSION, ['record', 'start', '/tmp/run.webm'], true)
    keepalive.noteCommand(SESSION, ['record', 'stop'], ok)

    await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
    expect(ping).not.toHaveBeenCalled()
  })

  it('ignores a start that failed and commands other than record', async () => {
    const { keepalive, ping } = setup()
    keepalive.noteCommand(SESSION, ['record', 'start', '/tmp/run.webm'], false)
    keepalive.noteCommand(SESSION, ['get', 'url'], true)

    await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
    expect(ping).not.toHaveBeenCalled()
  })

  it('lets a take that was never stopped retire after the limit', async () => {
    const { keepalive, ping } = setup()
    keepalive.noteCommand(SESSION, ['record', 'restart', '/tmp/run.webm'], true)

    await vi.advanceTimersByTimeAsync(RECORDING_KEEPALIVE_LIMIT_MS)
    const pings = ping.mock.calls.length
    expect(pings).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
    expect(ping).toHaveBeenCalledTimes(pings)
  })

  it('gives up when a ping fails, since the take is gone with its daemon', async () => {
    const { keepalive, ping } = setup({
      ping: async () => {
        throw new Error('Tab was closed')
      }
    })
    keepalive.noteCommand(SESSION, ['record', 'start', '/tmp/run.webm'], true)

    await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
    expect(ping).toHaveBeenCalledTimes(1)
  })

  it('does nothing when the idle timeout is off', async () => {
    const { keepalive, ping } = setup({ idleTimeoutMs: null })
    keepalive.noteCommand(SESSION, ['record', 'start', '/tmp/run.webm'], true)

    await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
    expect(ping).not.toHaveBeenCalled()
  })

  it('stops when the session closes', async () => {
    const { keepalive, ping, clock } = setup()
    keepalive.noteCommand(SESSION, ['record', 'start', '/tmp/run.webm'], true)
    clock.lastCommandAt = undefined

    await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
    expect(ping).not.toHaveBeenCalled()
  })
})
