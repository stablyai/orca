import { afterEach, describe, expect, it, vi } from 'vitest'
import { readPairedBotRosters, type PairedBotServers } from './paired-bot-rosters'

describe('readPairedBotRosters', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("gives a server whose read never settles its own deadline, without holding back another's bots", async () => {
    vi.useFakeTimers()
    const runtime: PairedBotServers = {
      listOrchestrationWorkerServers: async () => [
        { environmentId: 'env_stuck', name: 'Stuck' },
        { environmentId: 'env_ok', name: 'Answers' }
      ],
      callOrchestrationWorkerServer: (selector) =>
        selector === 'env_stuck'
          ? new Promise<unknown>(() => {})
          : Promise.resolve({
              bots: [
                {
                  id: 'docs',
                  name: 'Docs',
                  agent: 'claude',
                  paused: false,
                  specialty: null,
                  linked: []
                }
              ]
            })
    }
    let settled = false
    const read = readPairedBotRosters(runtime).then((rosters) => {
      settled = true
      return rosters
    })

    await vi.advanceTimersByTimeAsync(4_000)

    expect(settled).toBe(true)
    expect(await read).toEqual([
      { environmentId: 'env_stuck', server: { name: 'Stuck', on: 'Stuck' }, unreachable: true },
      {
        environmentId: 'env_ok',
        server: { name: 'Answers', on: 'Answers' },
        bots: [
          {
            id: 'docs',
            name: 'Docs',
            agent: 'claude',
            paused: false,
            specialty: null,
            linked: [],
            server: { name: 'Answers', on: 'Answers' }
          }
        ]
      }
    ])
  })
})
