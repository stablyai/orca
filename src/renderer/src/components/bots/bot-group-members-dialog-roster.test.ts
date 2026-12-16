import { describe, expect, it } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  groupMemberKeys,
  remoteRoster,
  withUnlistedMembers
} from './bot-group-members-dialog-roster'

// A WSL host's environment id holds a `:`, which its catalog host id encodes.
const WSL_ENVIRONMENT_ID = 'wsl:ubuntu-24.04'

function bot(hostId: ExecutionHostId, id: string): Bot {
  return stampBotHost(
    hostId,
    makeTestBot({ id, name: id, folder: id, chatSessionId: `chat-${id}` })
  )
}

describe('bot group members roster', () => {
  it('lists a saved WSL member once, under the key its catalog bot has', () => {
    const local = bot(LOCAL_EXECUTION_HOST_ID, 'here')
    const wsl = bot(toRuntimeExecutionHostId(WSL_ENVIRONMENT_ID), 'there')
    const remoteBots = remoteRoster([botRefKey(local), botRefKey(wsl)], [local, wsl], undefined)
    const group: BotGroup = {
      id: 'group-1',
      name: 'Release crew',
      hostId: LOCAL_EXECUTION_HOST_ID,
      revision: 1,
      createdAt: 1,
      folder: 'release-crew',
      folderWorkspaceId: 'workspace-1',
      replyMode: { kind: 'mentions' },
      members: [{ botId: local.id, sessionId: 'session-here' }],
      remoteMembers: remoteBots.map((member) => ({ ...member, computer: 'Ubuntu', joinedAfter: 0 }))
    }

    expect(remoteBots.map((member) => member.environmentId)).toEqual([WSL_ENVIRONMENT_ID])
    expect(withUnlistedMembers([local, wsl], group)).toHaveLength(2)
    expect(groupMemberKeys(group)).toEqual([botRefKey(local), botRefKey(wsl)])
    // Offline, the member is drawn from the room's record under the same key, and kept on save.
    const offline = withUnlistedMembers([local], group)
    expect(offline.map(botRefKey)).toEqual([botRefKey(local), botRefKey(wsl)])
    expect(remoteRoster(groupMemberKeys(group), offline, group)).toEqual(remoteBots)
  })
})
