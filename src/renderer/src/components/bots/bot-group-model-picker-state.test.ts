import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  resolvedDefaultSourceOf,
  writeBotGroupModelOverride,
  type BotGroupModelEntry
} from './bot-group-model-picker-state'

const callBotGroupRpc = vi.fn()

vi.mock('@/lib/bot-group-rpc', () => ({
  callBotGroupRpc: (...args: unknown[]) => callBotGroupRpc(...args)
}))

const BOT: Bot = {
  id: 'bot-pepe',
  name: 'Pepe',
  hostId: 'local',
  folder: 'pepe',
  folderWorkspaceId: 'fw-pepe',
  agent: 'codex',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

const GROUP: BotGroup = {
  id: 'grp-1',
  name: 'Engineering',
  hostId: 'local',
  revision: 1,
  folder: 'group-eng',
  folderWorkspaceId: 'fw-group-eng',
  createdAt: 1,
  replyMode: { kind: 'all' },
  members: [{ botId: BOT.id, sessionId: 'bot-group-member-pepe' }]
}

describe('bot group model picker state', () => {
  beforeEach(() => {
    callBotGroupRpc.mockReset()
  })

  it('surfaces an explicit fallback notice on method_not_found set and throws on reset', async () => {
    callBotGroupRpc.mockRejectedValue(
      new RuntimeRpcCallError({
        ok: false,
        id: 'req-1',
        error: { code: 'method_not_found', message: 'Unknown method bots.groups.setModel' }
      })
    )
    const setOption = vi.fn(async () => ({ snapshot: [] }))
    const entry: BotGroupModelEntry = {
      bot: BOT,
      member: GROUP.members[0],
      session: {
        optionSnapshot: [],
        isWorking: false,
        optionSurface: {
          getSnapshot: () => [],
          subscribe: () => () => {},
          setOption,
          invokeAction: async () => ({ snapshot: [] })
        }
      }
    }

    const outcome = await writeBotGroupModelOverride({
      group: GROUP,
      threadId: undefined,
      entry,
      model: 'o3-pro',
      onGroupChange: vi.fn()
    })
    expect(setOption).toHaveBeenCalledWith('model', 'o3-pro')
    expect(outcome.fallbackNotice).toContain('Update Orca')

    await expect(
      writeBotGroupModelOverride({
        group: GROUP,
        threadId: undefined,
        entry,
        model: null,
        onGroupChange: vi.fn()
      })
    ).rejects.toThrow('Update Orca')
  })

  it('resolves bot vs inherited default source from bots.groups.models info', () => {
    expect(resolvedDefaultSourceOf({ source: 'bot', botModel: 'gpt-5.4' })).toBe('bot')
    expect(resolvedDefaultSourceOf({ source: 'group', botModel: 'gpt-5.4' })).toBe('bot')
    expect(resolvedDefaultSourceOf({ source: 'default', botModel: null })).toBe('default')
    expect(resolvedDefaultSourceOf({ source: 'agent-default', botModel: null })).toBe(
      'agent-default'
    )
  })
})
