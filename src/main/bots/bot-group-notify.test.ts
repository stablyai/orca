import { describe, expect, it } from 'vitest'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'
import { botGroupContext, type BotGroup, type BotGroupMessage } from '../../shared/bots/bot-group'
import { startsBotGroupRequest } from '../../shared/bots/bot-group-schema'
import { assertBotGroupLocalNoticeCaller } from '../runtime/rpc/methods/bot-groups'
import { BOT_GROUP_DEFAULT_NOTICE_LABEL, notifyBotGroup } from './bot-group-notify'
import type { BotGroupRuntime } from './bot-group-runtime'

function createFakeGroupRuntime(group: BotGroup) {
  let storedGroup = group
  const messages = new Map<string, BotGroupMessage>()
  let sequence = 0
  let changedCalls = 0

  const runtime = {
    runtime: {
      bots: {
        assertEnabled: () => {}
      }
    },
    queues: new Map<string, Promise<void>>(),
    changed: () => {
      changedCalls += 1
    },
    store: {
      list: () => [storedGroup],
      get: (id: string) => {
        if (id !== storedGroup.id) {
          throw new Error('group not found')
        }
        return storedGroup
      },
      room: (id: string, threadId?: string) => {
        if (id !== storedGroup.id) {
          throw new Error('group not found')
        }
        if (threadId && !storedGroup.threads?.some((t) => t.id === threadId)) {
          throw new Error('thread not found')
        }
        return storedGroup
      },
      message: (id: string) => messages.get(id) ?? null,
      append: (message: Omit<BotGroupMessage, 'sequence'>) => {
        const stored: BotGroupMessage = { ...message, sequence: ++sequence }
        messages.set(stored.id, stored)
        return stored
      }
    }
  }

  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal BotGroupRuntime test double
    groups: runtime as unknown as BotGroupRuntime,
    setLocalNotices: (enabled: boolean) => {
      storedGroup = { ...storedGroup, localNotices: { enabled, updatedAt: 1_700_000_000_100 } }
    },
    messages,
    getChangedCalls: () => changedCalls
  }
}

const baseGroup: BotGroup = {
  id: 'group-ops',
  name: 'Ops Inbox',
  hostId: 'local',
  revision: 1,
  folder: 'ops-inbox',
  folderWorkspaceId: 'ws-ops',
  createdAt: 1_700_000_000_000,
  members: [{ botId: 'bot-1', sessionId: 'bot-group-member-1' }],
  replyMode: { kind: 'all' }
}

describe('bot group display-only notices (#72294)', () => {
  it('enforces per-group grant/revoke, dedupes by id, starts zero turns even on @mentions, and stays out of bot context', async () => {
    const { groups, setLocalNotices, messages, getChangedCalls } = createFakeGroupRuntime(baseGroup)

    // Off by default until owner grants access.
    await expect(
      notifyBotGroup(groups, {
        groupId: 'group-ops',
        id: 'backup-1',
        text: '@Ranger backup completed'
      })
    ).rejects.toThrow(/not enabled/i)
    expect(messages.size).toBe(0)

    // Owner grants local script notices.
    setLocalNotices(true)
    const first = await notifyBotGroup(groups, {
      groupId: 'Ops Inbox',
      id: 'backup-1',
      text: '@Ranger backup completed'
    })
    expect(first.deduped).toBe(false)
    expect(first.message.author).toEqual({
      kind: 'notice',
      label: BOT_GROUP_DEFAULT_NOTICE_LABEL,
      idempotencyKey: 'backup-1'
    })
    expect(first.message.turns).toEqual([])
    expect(startsBotGroupRequest(first.message)).toBe(false)
    expect(getChangedCalls()).toBe(1)

    // Retry with same id and payload dedupes without duplicating or republishing.
    const dup = await notifyBotGroup(groups, {
      groupId: 'group-ops',
      id: 'backup-1',
      text: '@Ranger backup completed'
    })
    expect(dup.deduped).toBe(true)
    expect(messages.size).toBe(1)
    expect(getChangedCalls()).toBe(1)

    // Reusing id with different text is refused.
    await expect(
      notifyBotGroup(groups, {
        groupId: 'group-ops',
        id: 'backup-1',
        text: 'Different body'
      })
    ).rejects.toThrow(BotFailureError)

    // Context automatically supplied to bots excludes notices completely.
    const ownerPost: BotGroupMessage = {
      id: 'owner-1',
      groupId: 'group-ops',
      sequence: 2,
      author: { kind: 'owner' },
      text: 'Status check',
      createdAt: 1_700_000_001_000,
      turns: []
    }
    const ctx = JSON.parse(
      botGroupContext([first.message, ownerPost], new Map(), {
        botId: 'bot-1',
        sessionId: 'bot-group-member-1'
      })
    )
    expect(ctx).toEqual([{ author: { kind: 'owner' }, text: 'Status check' }])

    // Owner revokes access -> immediately refused.
    setLocalNotices(false)
    await expect(
      notifyBotGroup(groups, {
        groupId: 'group-ops',
        id: 'backup-2',
        text: 'Another backup'
      })
    ).rejects.toThrow(/not enabled/i)
  })

  it('refuses agent sessions, remote agents, and plugins from posting local group notices', () => {
    expect(() =>
      assertBotGroupLocalNoticeCaller({ caller: { kind: 'local-cli' } }, undefined)
    ).not.toThrow()
    expect(() =>
      assertBotGroupLocalNoticeCaller({ caller: { kind: 'desktop' } }, undefined)
    ).not.toThrow()

    expect(() =>
      assertBotGroupLocalNoticeCaller({ caller: { kind: 'local-cli' } }, 'orca_session_id:bot-1')
    ).toThrow(/cannot post local group notices/i)
    expect(() =>
      assertBotGroupLocalNoticeCaller(
        { caller: { kind: 'paired-device', deviceId: 'dev-1', agent: true } },
        undefined
      )
    ).toThrow(/Remote agents cannot/i)
    expect(() =>
      assertBotGroupLocalNoticeCaller(
        {
          caller: { kind: 'local-cli' },
          plugin: { key: 'p1', name: 'P1', assertActive: () => {} }
        },
        undefined
      )
    ).toThrow(/authorized local scripts/i)
  })
})
