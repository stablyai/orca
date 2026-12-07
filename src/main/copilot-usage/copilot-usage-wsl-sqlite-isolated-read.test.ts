import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readCopilotWslSessionStoreParsedEvents } from './copilot-usage-wsl-sqlite-isolated-read'

const admit = vi.hoisted(() => vi.fn(async () => {}))
const fork = vi.hoisted(() => vi.fn())

vi.mock('../native-chat/transcript-filesystem/wsl-transcript-running-admission', () => ({
  admitWslTranscriptPath: admit
}))
vi.mock('./copilot-usage-wsl-sqlite-process-spawn', () => ({
  forkCopilotWslSqliteProcess: fork
}))

afterEach(() => {
  vi.clearAllMocks()
})

function withoutVitestWorkerIsolate<T>(run: () => Promise<T>): Promise<T> {
  const global = globalThis as { __vitest_worker__?: unknown }
  const previous = global.__vitest_worker__
  delete global.__vitest_worker__
  return run().finally(() => {
    if (previous !== undefined) {
      global.__vitest_worker__ = previous
    }
  })
}

describe('readCopilotWslSessionStoreParsedEvents', () => {
  it('gates UNC reads behind running-distro admission and forks a helper process', async () => {
    const dbPath = '\\\\wsl.localhost\\Ubuntu\\home\\u\\.copilot\\session-store.db'
    const child = new EventEmitter() as EventEmitter & {
      send: ReturnType<typeof vi.fn>
      kill: ReturnType<typeof vi.fn>
      killed: boolean
    }
    child.send = vi.fn()
    child.kill = vi.fn()
    child.killed = false
    fork.mockReturnValue(child)

    await withoutVitestWorkerIsolate(async () => {
      const pending = readCopilotWslSessionStoreParsedEvents(dbPath, 1_000)
      await Promise.resolve()
      expect(admit).toHaveBeenCalledWith(dbPath)
      expect(fork).toHaveBeenCalled()
      expect(child.send).toHaveBeenCalledWith({ id: 1, dbPath })
      child.emit('message', {
        id: 1,
        ok: true,
        events: [
          {
            sessionId: 's',
            eventKey: 'event:1',
            timestamp: '2026-01-01T00:00:00.000Z',
            model: null,
            cwd: null,
            inputTokens: 1,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
            reasoningOutputTokens: 0,
            totalTokens: 1,
            longContextInputTokens: 0,
            longContextCachedInputTokens: 0,
            longContextCacheWriteTokens: 0,
            longContextOutputTokens: 0
          }
        ]
      })
      const events = await pending
      expect(events).toHaveLength(1)
      expect(events[0]?.sessionId).toBe('s')
    })
  })

  it('rejects when the helper process misses its deadline', async () => {
    const dbPath = '\\\\wsl.localhost\\Ubuntu\\home\\u\\.copilot\\session-store.db'
    const child = new EventEmitter() as EventEmitter & {
      send: ReturnType<typeof vi.fn>
      kill: ReturnType<typeof vi.fn>
    }
    child.send = vi.fn()
    child.kill = vi.fn()
    fork.mockReturnValue(child)

    await withoutVitestWorkerIsolate(async () => {
      await expect(readCopilotWslSessionStoreParsedEvents(dbPath, 5)).rejects.toThrow(/timed out/i)
      expect(child.kill).toHaveBeenCalledWith('SIGKILL')
    })
  })
})
