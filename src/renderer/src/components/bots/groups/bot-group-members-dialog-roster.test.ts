import { describe, expect, it } from 'vitest'
import { setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../shared/bots/core/bot.test-fixture'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { folderGroupDraftRoster } from './bot-group-members-dialog-roster'
import { botSidebarEntryKey } from '../hosts/bot-sidebar-entry-keys'

const WSL_ENVIRONMENT_ID = 'wsl:ubuntu-24.04'

function bot(hostId: ExecutionHostId, id: string): Bot {
  return stampBotHost(
    hostId,
    makeTestBot({ id, name: id, folder: id, chatSessionId: `chat-${id}` })
  )
}

describe('folder group draft roster', () => {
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

    expect(folderGroupDraftRoster(['local/group-only'], [localA, localB], true)).toEqual({
      botCount: 0,
      eligibleKeys: []
    })

    expect(
      folderGroupDraftRoster([botSidebarEntryKey(sshBot)], [localA, localB, sshBot], true)
    ).toEqual({
      botCount: 1,
      eligibleKeys: []
    })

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

  it('drops paired bots spread over computers when no computer has two and keeps a relayed WSL pair', () => {
    const hostA1 = bot(toRuntimeExecutionHostId('paired-a'), 'pa-1')
    const hostB1 = bot(toRuntimeExecutionHostId('paired-b'), 'pb-1')
    expect(
      folderGroupDraftRoster(
        [botSidebarEntryKey(hostA1), botSidebarEntryKey(hostB1)],
        [hostA1, hostB1],
        true
      )
    ).toEqual({ botCount: 2, eligibleKeys: [] })

    const relayedHost = toRuntimeExecutionHostId(
      toRelayedWslHostEnvironmentId({
        pairedEnvironmentId: 'paired-env',
        hostEnvironmentId: WSL_ENVIRONMENT_ID
      })
    )
    const relayedA = bot(relayedHost, 'wsl-a')
    const relayedB = bot(relayedHost, 'wsl-b')
    expect(
      folderGroupDraftRoster(
        [
          botSidebarEntryKey(relayedA),
          botSidebarEntryKey(relayedB),
          botSidebarEntryKey(hostA1),
          botSidebarEntryKey(hostB1)
        ],
        [relayedA, relayedB, hostA1, hostB1],
        true
      )
    ).toEqual({ botCount: 4, eligibleKeys: [botRefKey(relayedA), botRefKey(relayedB)] })
  })

  it('keeps a same-host paired pair whose chats were never opened when the folder also has an SSH bot', () => {
    const hostA = toRuntimeExecutionHostId('paired-a')
    const a1 = { ...bot(hostA, 'pa-1'), chatSessionId: null }
    const a2 = { ...bot(hostA, 'pa-2'), chatSessionId: null }
    const sshBot = bot(toSshExecutionHostId('devbox'), 'remote-ssh')
    expect(
      folderGroupDraftRoster(
        [botSidebarEntryKey(a1), botSidebarEntryKey(a2), botSidebarEntryKey(sshBot)],
        [a1, a2, sshBot],
        true
      )
    ).toEqual({ botCount: 3, eligibleKeys: [botRefKey(a1), botRefKey(a2)] })
  })

  it('leaves unreachable hosts out of a folder draft and keeps paused bots on a live host', () => {
    const localA = bot(LOCAL_EXECUTION_HOST_ID, 'a')
    const localB = { ...bot(LOCAL_EXECUTION_HOST_ID, 'b'), paused: true }
    const pairedHost = toRuntimeExecutionHostId('paired-env')
    const pairedA = bot(pairedHost, 'p-a')
    const pairedB = bot(pairedHost, 'p-b')
    setBotHostListing({
      hosts: [
        { hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' },
        { hostId: pairedHost, state: 'offline' }
      ],
      updateNeeded: []
    })
    try {
      expect(
        folderGroupDraftRoster(
          [
            botSidebarEntryKey(pairedA),
            botSidebarEntryKey(pairedB),
            botSidebarEntryKey(localA),
            botSidebarEntryKey(localB)
          ],
          [pairedA, pairedB, localA, localB],
          true
        )
      ).toEqual({ botCount: 4, eligibleKeys: [botRefKey(localA), botRefKey(localB)] })
    } finally {
      setBotHostListing({ hosts: [], updateNeeded: [] })
    }
  })

  it('falls back to a relayed WSL pair when the mixed draft drops below two bots', () => {
    const local = bot(LOCAL_EXECUTION_HOST_ID, 'local')
    const paired = { ...bot(toRuntimeExecutionHostId('paired-env'), 'paired'), chatSessionId: null }
    const relayedHost = toRuntimeExecutionHostId(
      toRelayedWslHostEnvironmentId({
        pairedEnvironmentId: 'paired-env',
        hostEnvironmentId: WSL_ENVIRONMENT_ID
      })
    )
    const wslA = bot(relayedHost, 'wsl-a')
    const wslB = bot(relayedHost, 'wsl-b')
    expect(
      folderGroupDraftRoster(
        [
          botSidebarEntryKey(local),
          botSidebarEntryKey(paired),
          botSidebarEntryKey(wslA),
          botSidebarEntryKey(wslB)
        ],
        [local, paired, wslA, wslB],
        true
      )
    ).toEqual({ botCount: 4, eligibleKeys: [botRefKey(wslA), botRefKey(wslB)] })
  })

  it('keeps a folder draft within the bots a group can be created with', () => {
    const local = Array.from({ length: 40 }, (_, index) =>
      bot(LOCAL_EXECUTION_HOST_ID, `local-${index}`)
    )
    const localDraft = folderGroupDraftRoster(local.map(botSidebarEntryKey), local, true)
    expect(localDraft.botCount).toBe(40)
    expect(localDraft.eligibleKeys).toEqual(local.slice(0, 32).map(botRefKey))

    const pairedHost = toRuntimeExecutionHostId('paired-env')
    const paired = Array.from({ length: 40 }, (_, index) => bot(pairedHost, `paired-${index}`))
    expect(
      folderGroupDraftRoster(paired.map(botSidebarEntryKey), paired, true).eligibleKeys
    ).toEqual(paired.slice(0, 32).map(botRefKey))

    const mixed = [paired[0], local[0], ...paired.slice(1, 35)]
    const mixedDraft = folderGroupDraftRoster(
      mixed.map(botSidebarEntryKey),
      [...local, ...paired],
      true
    )
    expect(mixedDraft.eligibleKeys).toEqual(
      [paired[0], local[0], ...paired.slice(1, 31)].map(botRefKey)
    )
  })

  it('keeps the local bot when capping a draft that spans computers', () => {
    const hostA = toRuntimeExecutionHostId('paired-a')
    const hostB = toRuntimeExecutionHostId('paired-b')
    const pairedA = Array.from({ length: 16 }, (_, index) => bot(hostA, `a-${index}`))
    const pairedB = Array.from({ length: 16 }, (_, index) => bot(hostB, `b-${index}`))
    const local = bot(LOCAL_EXECUTION_HOST_ID, 'local')
    const folder = [...pairedA, ...pairedB, local]
    const draft = folderGroupDraftRoster(folder.map(botSidebarEntryKey), folder, true)
    expect(draft.eligibleKeys).toEqual([...pairedA, ...pairedB.slice(0, 15), local].map(botRefKey))
  })
})
