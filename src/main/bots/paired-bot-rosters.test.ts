import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  readPairedBotRosters,
  readPairedServerBots,
  withPairedBotRosters,
  type PairedBotServers
} from './paired-bot-rosters'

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

describe('readPairedServerBots', () => {
  it('asks each peer only for its own bots and drops a pairing back to this host', async () => {
    const calls: [string, string, unknown][] = []
    const runtimeIds: Record<string, string> = { b: 'rt-b', self: 'rt-a' }
    const runtime: PairedBotServers = {
      listOrchestrationWorkerServers: async () => [
        { environmentId: 'b', name: 'mac-studio' },
        { environmentId: 'self', name: 'orca-ha' },
        { environmentId: 'down', name: 'down' }
      ],
      callOrchestrationWorkerServer: async (selector, method, params) => {
        calls.push([selector, method, params])
        if (selector === 'down') {
          throw new Error('unreachable')
        }
        return method === 'status.get'
          ? { runtimeId: runtimeIds[selector] }
          : {
              bots: [
                {
                  id: `${selector}-1`,
                  name: 'Homelab Backup',
                  agent: 'claude',
                  paused: false,
                  specialty: null,
                  linked: []
                }
              ]
            }
      }
    }
    const { answer } = await readPairedServerBots(runtime, 'rt-a')
    expect(answer.runtimeId).toBe('rt-a')
    expect(answer.servers.map((s) => [s.name, s.runtimeId, s.bots?.map((b) => b.name)])).toEqual([
      ['mac-studio', 'rt-b', ['Homelab Backup']],
      ['down', null, undefined]
    ])
    expect(
      calls.filter(([, method]) => method === 'bots.roster').map(([, , params]) => params)
    ).toEqual([{ withoutChats: true }, { withoutChats: true }, { withoutChats: true }])
  })
})
