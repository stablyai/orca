import { describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../dispatcher'
import { BOT_METHODS } from './bots'

describe("bots.roster's background routines", () => {
  it('reports read-only Look around and Memory upkeep switches for local and paired bots without leaking focus or breaking older servers', async () => {
    const runtime = new OrcaRuntimeService(null)
    const customized = makeTestBot({
      id: 'codex-bot',
      name: 'Coordinator',
      agent: 'codex',
      folder: 'nonexistent-test-folder-1',
      lookAround: {
        on: false,
        every: 'mornings',
        weekdaysOnly: false,
        focus: 'private owner focus note',
        since: 100
      },
      tidyUp: {
        on: true,
        every: 'week',
        at: '04:30',
        since: 200,
        atSince: 300
      }
    })
    const unsupportedLook = makeTestBot({
      id: 'opencode-bot',
      name: 'Builder',
      agent: 'opencode',
      folder: 'nonexistent-test-folder-2'
    })
    vi.spyOn(runtime.bots, 'list').mockReturnValue([customized, unsupportedLook])
    vi.spyOn(runtime, 'listOrchestrationWorkerServers').mockResolvedValue([
      { environmentId: 'env_current', name: 'Studio' },
      { environmentId: 'env_older', name: 'Legacy' }
    ])
    vi.spyOn(runtime, 'callOrchestrationWorkerServer').mockImplementation(async (selector) => {
      if (selector === 'env_current') {
        return {
          bots: [
            {
              id: 'remote-claude',
              name: 'Reviewer',
              agent: 'claude',
              paused: false,
              specialty: null,
              linked: [],
              lookAround: { on: true, every: 'twice-daily', weekdaysOnly: true },
              memoryUpkeep: { on: false, every: 'night', at: '03:00' }
            }
          ]
        }
      }
      return {
        bots: [
          {
            id: 'remote-legacy',
            name: 'Older',
            agent: 'codex',
            paused: false,
            specialty: null,
            linked: []
          },
          {
            id: 'remote-future',
            name: 'NewerPreset',
            agent: 'codex',
            paused: false,
            specialty: null,
            linked: [],
            lookAround: { on: true, every: 'future-preset', weekdaysOnly: true },
            memoryUpkeep: { on: true, every: 'night', at: '03:00' }
          }
        ]
      }
    })

    const response = await new RpcDispatcher({ runtime, methods: BOT_METHODS }).dispatch(
      {
        id: 'roster-routines',
        authToken: 'local',
        method: 'bots.roster',
        params: { allComputers: true, withoutChats: true }
      },
      { caller: { kind: 'desktop' } }
    )

    expect(response.ok && response.result).toEqual({
      bots: [
        {
          id: 'codex-bot',
          name: 'Coordinator',
          agent: 'codex',
          paused: false,
          specialty: null,
          linked: [],
          lookAround: { on: false, every: 'mornings', weekdaysOnly: false },
          memoryUpkeep: { on: true, every: 'week', at: '04:30' }
        },
        {
          id: 'opencode-bot',
          name: 'Builder',
          agent: 'opencode',
          paused: false,
          specialty: null,
          linked: [],
          lookAround: null,
          memoryUpkeep: { on: true, every: 'night', at: '03:00' }
        },
        {
          id: 'remote-claude',
          name: 'Reviewer',
          agent: 'claude',
          paused: false,
          specialty: null,
          linked: [],
          lookAround: { on: true, every: 'twice-daily', weekdaysOnly: true },
          memoryUpkeep: { on: false, every: 'night', at: '03:00' },
          server: { name: 'Studio', on: 'Studio' }
        },
        {
          id: 'remote-legacy',
          name: 'Older',
          agent: 'codex',
          paused: false,
          specialty: null,
          linked: [],
          server: { name: 'Legacy', on: 'Legacy' }
        },
        {
          id: 'remote-future',
          name: 'NewerPreset',
          agent: 'codex',
          paused: false,
          specialty: null,
          linked: [],
          memoryUpkeep: { on: true, every: 'night', at: '03:00' },
          server: { name: 'Legacy', on: 'Legacy' }
        }
      ],
      unreachable: []
    })
  })
})
