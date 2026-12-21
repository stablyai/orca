import { afterEach, describe, expect, it, vi } from 'vitest'
import { readPairedBotRosters, withPairedBotRosters } from './paired-bot-rosters'

afterEach(() => {
  vi.useRealTimers()
})

describe('readPairedBotRosters', () => {
  it('marks a hung paired server unreachable after the deadline and still lists the others', async () => {
    vi.useFakeTimers()
    let hungSignal: AbortSignal | undefined
    const reading = readPairedBotRosters({
      listOrchestrationWorkerServers: async () => [
        { environmentId: 'env-online', name: 'Studio' },
        { environmentId: 'env-hung', name: 'BuildBox' }
      ],
      callOrchestrationWorkerServer: async (
        selector,
        _method,
        _params,
        _timeoutMs,
        _envelope,
        internal
      ) => {
        if (selector === 'env-hung') {
          hungSignal = internal?.signal
          return await new Promise(() => {})
        }
        return {
          bots: [
            {
              id: 'bot-remote',
              name: 'Builder',
              agent: 'codex',
              paused: false,
              specialty: null,
              linked: []
            }
          ]
        }
      }
    })

    await vi.advanceTimersByTimeAsync(4_000)
    const rosters = await reading

    expect(hungSignal?.aborted).toBe(true)
    expect(withPairedBotRosters([], rosters)).toEqual({
      bots: [
        {
          id: 'bot-remote',
          name: 'Builder',
          agent: 'codex',
          paused: false,
          specialty: null,
          linked: [],
          server: { name: 'Studio', on: 'Studio' }
        }
      ],
      unreachable: [{ name: 'BuildBox' }]
    })
  })
})
