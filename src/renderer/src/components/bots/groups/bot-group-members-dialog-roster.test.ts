import { describe, expect, it } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  blocksPick,
  groupMemberKeys,
  isRelayedWslBotHost,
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

  it('makes a group only on one paired computer’s WSL host, never mixed with another host', () => {
    const relayed = toRuntimeExecutionHostId(
      toRelayedWslHostEnvironmentId({
        pairedEnvironmentId: 'paired-env',
        hostEnvironmentId: WSL_ENVIRONMENT_ID
      })
    )
    const paired = toRuntimeExecutionHostId('paired-env')
    const ownWsl = toRuntimeExecutionHostId(WSL_ENVIRONMENT_ID)
    const creating = (...hosts: ExecutionHostId[]) => ({
      picked: false,
      pickHosts: new Set(hosts),
      roomHere: false
    })

    expect(isRelayedWslBotHost(relayed)).toBe(true)
    expect(isRelayedWslBotHost(ownWsl)).toBe(false)
    expect(isRelayedWslBotHost(paired)).toBe(false)
    // All on one relayed host: the group is made on that host, so its bots stay pickable.
    expect(blocksPick(relayed, creating())).toBe(false)
    expect(blocksPick(relayed, creating(relayed))).toBe(false)
    // Mixed with this computer's bots, either way round, it would span computers: blocked.
    expect(blocksPick(relayed, creating(LOCAL_EXECUTION_HOST_ID))).toBe(true)
    expect(blocksPick(LOCAL_EXECUTION_HOST_ID, creating(relayed))).toBe(true)
    expect(blocksPick(paired, creating(relayed))).toBe(true)
    // A room already here never takes one.
    expect(blocksPick(relayed, { picked: false, pickHosts: new Set(), roomHere: true })).toBe(true)
    // Other hosts mix as before.
    expect(blocksPick(paired, creating(LOCAL_EXECUTION_HOST_ID))).toBe(false)
    expect(blocksPick(ownWsl, creating(LOCAL_EXECUTION_HOST_ID))).toBe(false)
    expect(blocksPick(LOCAL_EXECUTION_HOST_ID, creating(paired))).toBe(false)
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
    const pickHosts = new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID, relayedHost])
    expect(
      blocksPick(relayedHost, {
        picked: saved.includes(botRefKey(relayed)),
        pickHosts,
        roomHere: true
      })
    ).toBe(false)
    expect(
      blocksPick(relayedHost, {
        picked: false,
        pickHosts: new Set([LOCAL_EXECUTION_HOST_ID]),
        roomHere: true
      })
    ).toBe(true)
    expect(remoteRoster(saved, bots, group).map((member) => member.botId)).toEqual(['dora'])
    // Unpicking it and saving sends a roster without it, so the room stops asking it.
    const unpicked = saved.filter((key) => key !== botRefKey(relayed))
    expect(remoteRoster(unpicked, bots, group)).toEqual([])
  })
})
