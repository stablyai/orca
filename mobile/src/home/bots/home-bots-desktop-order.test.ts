// Home's Manual order is the desktop's: its folders, then the root it saved, with a bot it has not placed yet after the leading folder.
import { expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

import { botFolderMirrorOf } from '../../../../src/shared/bots/bot-folder-mirror'
import { BotGroupSchema } from '../../../../src/shared/bots/bot-group-record-schema'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../src/shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { hostBotsKey } from '../../bots/host-bots-read'
import { phoneBotSchema } from '../../bots/host-bots-operations'
import type { Translate } from '../../i18n/mobile-i18n'
import { homeBotFolders, homeBotRoots } from './home-bot-folders'
import { homeBotComputerIds, orderHomeBotRows } from './home-bot-desktop-order'
import { homeBotRows } from './home-bot-rows'
import type { HomeComputerBots } from './home-bots-query'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only invoke t(key, fallback).
const t = ((_key: string, fallback: string) => fallback) as Translate
const SERVER: ExecutionHostId = 'runtime:server'

type Mirror = ReturnType<typeof botFolderMirrorOf>

function desktop(
  pairedHostId: string,
  executionHost: ExecutionHostId,
  installationId: string,
  botIds: readonly string[],
  folders?: Mirror
) {
  return {
    key: hostBotsKey(pairedHostId, executionHost),
    pairedHostId,
    executionHost,
    installationId,
    ...(executionHost === LOCAL_EXECUTION_HOST_ID ? {} : { serverLabel: 'Server' }),
    answer: {
      kind: 'bots' as const,
      bots: botIds.map((id) =>
        phoneBotSchema.parse({
          id,
          name: id,
          folder: id,
          folderWorkspaceId: id,
          agent: 'claude',
          paused: false,
          avatar: null,
          notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
          members: [],
          slack: null,
          linear: null,
          github: null,
          google: false
        })
      ),
      hideBotCreated: false,
      view: DEFAULT_BOT_SIDEBAR_VIEW,
      enabled: true,
      takesCreate: true,
      takesTemplates: true,
      waits: {},
      needsYou: {},
      ...(folders ? { folders } : {})
    }
  }
}

const group = BotGroupSchema.parse({
  id: 'g1',
  name: 'g1',
  hostId: 'local',
  revision: 1,
  folder: 'g1',
  folderWorkspaceId: 'g1',
  createdAt: 0,
  members: [],
  formerSessionIds: [],
  replyMode: { kind: 'all' }
})

it("lists a desktop's Manual order: folders, the root, and a bot not yet placed right after the leading folder", () => {
  // The desktop: a folder of a and b; loose c, a group g1 and a relayed bot s1. Bot d is not placed yet.
  const mirror = botFolderMirrorOf({
    folders: [{ id: 'work', name: 'Work', folded: false, keys: ['local/a', 'local/b'] }],
    loose: ['local/c', 'local/g1', `${SERVER}/s1`]
  })
  const answers = [
    desktop('p1', LOCAL_EXECUTION_HOST_ID, 'install-p1', ['a', 'b', 'c', 'd'], mirror),
    desktop('p1', SERVER, 'install-server', ['s1'])
  ]
  const read: HomeComputerBots = {
    answers,
    groupsByKey: { [hostBotsKey('p1', LOCAL_EXECUTION_HOST_ID)]: [group] },
    accessRequests: {},
    epoch: 'e1',
    readAt: 1
  }
  const bots = homeBotRows({
    hosts: [{ id: 'p1', name: 'Desk', installationId: 'install-p1' }],
    hostStates: { p1: 'connected' },
    unreachableHosts: new Set(),
    botsByHost: { p1: read },
    freshHosts: new Set(['p1']),
    kept: {},
    hydrated: new Set(['p1']),
    worktreeInfo: {},
    now: 2000,
    t
  })
  const ordered = orderHomeBotRows(bots.rows, 'manual', {
    computers: ['p1'],
    folders: homeBotFolders(bots.folderSource),
    roots: homeBotRoots(bots.folderSource),
    sortByOf: () => 'manual'
  })
  expect(ordered.map((row) => row.title)).toEqual(['a', 'b', 'd', 'c', 'g1', 's1'])
})

it('keeps the original desktop folder in place when a relay takes over and hands back', () => {
  const mirror = botFolderMirrorOf({
    folders: [{ id: 'work', name: 'Work', folded: false, keys: ['local/b', 'local/a'] }],
    loose: []
  })
  const direct = desktop('desk', LOCAL_EXECUTION_HOST_ID, 'studio', ['a', 'b'], mirror)
  const laptop = desktop('laptop', LOCAL_EXECUTION_HOST_ID, 'travel', ['loose'])
  const relay = desktop('laptop', SERVER, 'studio', ['a', 'b'])
  const read = (answers: HomeComputerBots['answers']): HomeComputerBots => ({
    answers,
    groupsByKey: {},
    accessRequests: {},
    epoch: 'e',
    readAt: 2
  })
  for (const online of [true, false, true]) {
    const freshHosts = new Set(online ? ['desk', 'laptop'] : ['laptop'])
    const bots = homeBotRows({
      hosts: [
        { id: 'desk', name: 'Desk', installationId: 'studio' },
        { id: 'laptop', name: 'Laptop', installationId: 'travel' }
      ],
      hostStates: { desk: online ? 'connected' : 'disconnected', laptop: 'connected' },
      unreachableHosts: new Set(online ? [] : ['desk']),
      botsByHost: { ...(online ? { desk: read([direct]) } : {}), laptop: read([laptop, relay]) },
      freshHosts,
      kept: { desk: { answers: [{ ...direct, readAt: 1 }], groupsByKey: {}, lastActivity: {} } },
      hydrated: new Set(['desk', 'laptop']),
      worktreeInfo: {},
      now: 2000,
      t
    })
    const source = {
      computers: homeBotComputerIds(bots.folderSource),
      folders: homeBotFolders(bots.folderSource),
      roots: homeBotRoots(bots.folderSource),
      sortByOf: (id: string) => bots.sortByByComputer[id]
    }
    expect(source.folders.map((folder) => folder.id)).toEqual(['desk/work'])
    expect(orderHomeBotRows(bots.rows, 'recent', source)).toBe(bots.rows)
    for (const mode of ['manual', 'computer'] as const) {
      const rows = orderHomeBotRows(bots.rows, mode, source)
      expect(rows.map((row) => row.title)).toEqual(['b', 'a', 'loose'])
    }
  }
})
