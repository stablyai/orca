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

describe('paired bot roster launch', () => {
  it('keeps configured and confirmed-default launch, and leaves undisclosed or rejected launch unknown', async () => {
    const entry = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      name: id,
      agent: 'claude',
      paused: false,
      specialty: null,
      linked: [],
      ...extra
    })
    const runtime = {
      listOrchestrationWorkerServers: async () => [{ environmentId: 'desk', name: 'Desk' }],
      callOrchestrationWorkerServer: async () => ({
        bots: [
          entry('model', { launch: { model: 'x/y', options: { effort: 'high' } } }),
          entry('default', { launch: null }),
          entry('older'),
          entry('invalid', { launch: { model: '' } }),
          entry('bad-model', { launch: { model: 7, options: { effort: 'high' } } }),
          entry('bad-effort', { launch: { model: 'x/y', options: { effort: 5 } } }),
          entry('extra-field', { launch: { model: 'x/y', unexpected: true } })
        ]
      })
    }

    const rosters = await readPairedBotRosters(runtime)
    const roster = rosters[0]
    if (!roster || !('bots' in roster)) {
      throw new Error('Expected the paired server to answer')
    }
    expect(roster.bots.map((bot) => bot.launch)).toEqual([
      { model: 'x/y', options: { effort: 'high' } },
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined
    ])
  })
})
