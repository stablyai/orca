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
import { toRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  blocksPick,
  groupMemberKeys,
  isRelayedWslBotHost,
  mixable,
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

  it('keeps bots on a paired computer’s WSL host out of a room here', () => {
    const relayed = toRuntimeExecutionHostId(
      toRelayedWslHostEnvironmentId({
        pairedEnvironmentId: 'paired-env',
        hostEnvironmentId: WSL_ENVIRONMENT_ID
      })
    )
    const paired = toRuntimeExecutionHostId('paired-env')

    expect(isRelayedWslBotHost(relayed)).toBe(true)
    expect(mixable(relayed)).toBe(false)
    // This computer's own WSL host and a directly paired computer still mix.
    expect(isRelayedWslBotHost(toRuntimeExecutionHostId(WSL_ENVIRONMENT_ID))).toBe(false)
    expect(mixable(toRuntimeExecutionHostId(WSL_ENVIRONMENT_ID))).toBe(true)
    expect(mixable(paired)).toBe(true)
    expect(mixable(LOCAL_EXECUTION_HOST_ID)).toBe(true)
  })

  it('lets a saved member on a paired computer’s WSL host be removed, and not picked again', () => {
    const local = bot(LOCAL_EXECUTION_HOST_ID, 'here')
    const relayedHost = toRuntimeExecutionHostId(
      toRelayedWslHostEnvironmentId({
        pairedEnvironmentId: 'paired-env',
        hostEnvironmentId: WSL_ENVIRONMENT_ID
      })
    )
    const relayed = bot(relayedHost, 'dora')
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
      remoteMembers: remoteRoster([botRefKey(relayed)], [relayed], undefined).map((member) => ({
        ...member,
        computer: 'Zephyrus',
        joinedAfter: 0
      }))
    }
    const saved = groupMemberKeys(group)
    const bots = withUnlistedMembers([local, relayed], group)

    // Picked as saved, its row can be toggled off; unpicked, it can't be picked again.
    expect(blocksPick(relayedHost, saved.includes(botRefKey(relayed)))).toBe(false)
    expect(blocksPick(relayedHost, false)).toBe(true)
    expect(remoteRoster(saved, bots, group).map((member) => member.botId)).toEqual(['dora'])
    // Unpicking it and saving sends a roster without it, so the room stops asking it.
    const unpicked = saved.filter((key) => key !== botRefKey(relayed))
    expect(remoteRoster(unpicked, bots, group)).toEqual([])
  })
})
