import { describe, expect, it } from 'vitest'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  blocksPick,
  folderGroupDraftRoster,
  groupMemberKeys,
  isRelayedWslBotHost,
  remoteRoster,
  withUnlistedMembers
} from './bot-group-members-dialog-roster'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'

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

  it('builds a folder group draft roster in folder order while ignoring groups, offline keys, and duplicates', () => {
    const a = bot(LOCAL_EXECUTION_HOST_ID, 'alpha')
    const b = bot(LOCAL_EXECUTION_HOST_ID, 'beta')
    const paired = bot(toRuntimeExecutionHostId('paired-env'), 'gamma')
    const folderKeys = [
      'local/existing-group',
      botSidebarEntryKey(b),
      'local/offline-bot',
      botSidebarEntryKey(paired),
      botSidebarEntryKey(b),
      botSidebarEntryKey(a)
    ]

    expect(folderGroupDraftRoster(folderKeys, [a, b, paired], true)).toEqual({
      botCount: 3,
      eligibleKeys: [botRefKey(b), botRefKey(paired), botRefKey(a)]
    })
  })

  it('handles empty folders, SSH-only folders, relayed WSL mixes, and non-mixing windows', () => {
    const localA = bot(LOCAL_EXECUTION_HOST_ID, 'a')
    const localB = bot(LOCAL_EXECUTION_HOST_ID, 'b')
    const sshHost = toSshExecutionHostId('devbox')
    const sshBot = bot(sshHost, 'remote-ssh')
    const relayedHost = toRuntimeExecutionHostId(
      toRelayedWslHostEnvironmentId({
        pairedEnvironmentId: 'paired-env',
        hostEnvironmentId: WSL_ENVIRONMENT_ID
      })
    )
    const relayedA = bot(relayedHost, 'wsl-a')
    const relayedB = bot(relayedHost, 'wsl-b')

    // Empty folder (or group-chat-only keys).
    expect(folderGroupDraftRoster(['local/group-only'], [localA, localB], true)).toEqual({
      botCount: 0,
      eligibleKeys: []
    })

    // SSH-only folder cannot mix into a local group.
    expect(
      folderGroupDraftRoster([botSidebarEntryKey(sshBot)], [localA, localB, sshBot], true)
    ).toEqual({
      botCount: 1,
      eligibleKeys: []
    })

    // Local + SSH keeps the eligible local bots.
    expect(
      folderGroupDraftRoster(
        [botSidebarEntryKey(sshBot), botSidebarEntryKey(localA), botSidebarEntryKey(localB)],
        [localA, localB, sshBot],
        true
      )
    ).toEqual({
      botCount: 3,
      eligibleKeys: [botRefKey(localA), botRefKey(localB)]
    })

    // 1 relayed WSL bot + 2 local bots selects the compatible >= 2 local cluster.
    expect(
      folderGroupDraftRoster(
        [botSidebarEntryKey(relayedA), botSidebarEntryKey(localA), botSidebarEntryKey(localB)],
        [relayedA, localA, localB],
        true
      )
    ).toEqual({
      botCount: 3,
      eligibleKeys: [botRefKey(localA), botRefKey(localB)]
    })

    // 2 relayed WSL bots on the same host + 1 local bot selects the relayed cluster.
    expect(
      folderGroupDraftRoster(
        [botSidebarEntryKey(localA), botSidebarEntryKey(relayedA), botSidebarEntryKey(relayedB)],
        [localA, relayedA, relayedB],
        true
      )
    ).toEqual({
      botCount: 3,
      eligibleKeys: [botRefKey(relayedA), botRefKey(relayedB)]
    })

    // Two bots on paired host A + one on paired host B (no local bot) picks host A so Create is ready.
    const hostA1 = bot(toRuntimeExecutionHostId('paired-a'), 'pa-1')
    const hostA2 = bot(toRuntimeExecutionHostId('paired-a'), 'pa-2')
    const hostB1 = bot(toRuntimeExecutionHostId('paired-b'), 'pb-1')
    expect(
      folderGroupDraftRoster(
        [botSidebarEntryKey(hostB1), botSidebarEntryKey(hostA1), botSidebarEntryKey(hostA2)],
        [hostA1, hostA2, hostB1],
        true
      )
    ).toEqual({
      botCount: 3,
      eligibleKeys: [botRefKey(hostA1), botRefKey(hostA2)]
    })

    // Non-mixing window (canMix = false) picks a single host's cluster.
    const pairedA = bot(toRuntimeExecutionHostId('paired-env'), 'p-a')
    expect(
      folderGroupDraftRoster(
        [botSidebarEntryKey(pairedA), botSidebarEntryKey(localA), botSidebarEntryKey(localB)],
        [pairedA, localA, localB],
        false
      )
    ).toEqual({
      botCount: 3,
      eligibleKeys: [botRefKey(localA), botRefKey(localB)]
    })
  })
})
