import { describe, expect, it } from 'vitest'
import { botRefKey } from '@/lib/bot-hosts'
import type { BotGroup, BotGroupRemoteMember } from '#shared/bots/groups/bot-group'
import { groupHasAnyMemberOnHost, isGroupOwnerStillInRoster } from './bot-item-cold-restore'

function makeRemoteMember(overrides: Partial<BotGroupRemoteMember> = {}): BotGroupRemoteMember {
  return {
    environmentId: 'env-a-to-r1',
    botId: 'bot-r1',
    chatSessionId: 'chat-r1-home',
    computer: 'Linux R1',
    joinedAfter: 0,
    name: 'R1 Bot',
    avatar: null,
    agent: 'claude',
    ...overrides
  }
}

function makeGroup(overrides: Partial<BotGroup> = {}): BotGroup {
  return {
    id: 'group-1',
    name: 'Mixed Fleet',
    hostId: 'local',
    revision: 1,
    folder: 'mixed-fleet',
    folderWorkspaceId: 'ws-group-1',
    createdAt: 1,
    members: [{ botId: 'bot-a1', sessionId: 'sess-a1' }],
    remoteMembers: [makeRemoteMember()],
    replyMode: { kind: 'all' },
    ...overrides
  }
}

describe('foreign-group cold restore membership classification', () => {
  const viewerR1OwnerKey = botRefKey({ hostId: 'runtime:env-b-to-r1', id: 'bot-r1' })

  it('recognizes a still-present remote member on an offline host so cold restore settles as offline instead of member_removed', () => {
    const group = {
      ...makeGroup({ remoteMembers: [makeRemoteMember({ botId: 'bot-r1' })] }),
      hostId: 'runtime:env-b-to-a' as const
    }

    // R1 is offline so resolvedMemberKeys only has A's local bot.
    const resolvedMemberKeys = [botRefKey({ hostId: 'runtime:env-b-to-a', id: 'bot-a1' })]
    expect(isGroupOwnerStillInRoster(group, viewerR1OwnerKey, resolvedMemberKeys)).toBe(true)
  })

  it('immediately classifies a removed remote member as absent even when its host is offline (no stuck cold_deferred)', () => {
    const group = {
      ...makeGroup({
        // bot-r1 was removed from A's group; only bot-r2 remains.
        remoteMembers: [makeRemoteMember({ environmentId: 'env-a-to-r2', botId: 'bot-r2' })]
      }),
      hostId: 'runtime:env-b-to-a' as const
    }

    const resolvedMemberKeys = [botRefKey({ hostId: 'runtime:env-b-to-a', id: 'bot-a1' })]
    expect(isGroupOwnerStillInRoster(group, viewerR1OwnerKey, resolvedMemberKeys)).toBe(false)
    expect(groupHasAnyMemberOnHost(group, 'runtime:env-b-to-r1', resolvedMemberKeys)).toBe(false)
  })

  it('preserves exact environmentId matching for local groups', () => {
    const localGroup = makeGroup({
      hostId: 'local',
      remoteMembers: [makeRemoteMember({ environmentId: 'env-a-to-r1', botId: 'bot-r1' })]
    })
    const exactKey = botRefKey({ hostId: 'runtime:env-a-to-r1', id: 'bot-r1' })
    const otherEnvKey = botRefKey({ hostId: 'runtime:env-b-to-r1', id: 'bot-r1' })

    expect(isGroupOwnerStillInRoster(localGroup, exactKey)).toBe(true)
    expect(isGroupOwnerStillInRoster(localGroup, otherEnvKey)).toBe(false)
  })

  it('checks group.members strictly for the group-owning host on a foreign group', () => {
    const group = {
      ...makeGroup({ members: [{ botId: 'bot-a1', sessionId: 'sess-a1' }] }),
      hostId: 'runtime:env-b-to-a' as const
    }

    const presentKey = botRefKey({ hostId: 'runtime:env-b-to-a', id: 'bot-a1' })
    const removedKey = botRefKey({ hostId: 'runtime:env-b-to-a', id: 'bot-a-removed' })
    expect(isGroupOwnerStillInRoster(group, presentKey)).toBe(true)
    expect(isGroupOwnerStillInRoster(group, removedKey)).toBe(false)
    expect(groupHasAnyMemberOnHost(group, 'runtime:env-b-to-a')).toBe(true)
  })
})
