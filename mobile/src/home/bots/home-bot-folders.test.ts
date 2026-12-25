// Home is one list, so a desktop's folder holds bots from every computer, each bot in one place.
import { expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../src/shared/bots/sidebar/bot-sidebar-view'
import {
  arrangeByFolders,
  normalizeBotFolderMirror
} from '../../../../src/shared/bots/folders/bot-folder-mirror'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { hostBotsKey } from '../../bots/core/host-bots-read'
import { phoneBotSchema } from '../../bots/core/host-bots-operations'
import type { Translate } from '../../i18n/mobile-i18n'
import { filterHomeBotRows, homeBotFolders, separatelyListedFolderKeys } from './home-bot-folders'
import { homeBotRows } from './home-bot-rows'
import type { HomeComputerBots } from './home-bots-query'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only invoke t(key, fallback).
const t = ((_key: string, fallback: string) => fallback) as Translate
// Each desktop names the same server its own way; only the installation id is shared.
const STUDIO_SERVER: ExecutionHostId = 'runtime:studio-server'
const AIR_SERVER: ExecutionHostId = 'runtime:air-server'

type Folders = Record<string, readonly string[]>

function computer(
  pairedHostId: string,
  executionHost: ExecutionHostId,
  installationId: string,
  botIds: readonly string[],
  folders?: Folders
) {
  const key = hostBotsKey(pairedHostId, executionHost)
  return {
    key,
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
      ...(folders
        ? {
            folders: normalizeBotFolderMirror({
              folders: Object.entries(folders).map(([name, keys]) => ({
                id: name.toLowerCase(),
                name,
                folded: false,
                keys: [...keys]
              }))
            })
          }
        : {})
    }
  }
}

function home(order: readonly string[], answers: readonly ReturnType<typeof computer>[]) {
  const read = (hostId: string): HomeComputerBots => ({
    answers: answers.filter((entry) => entry.pairedHostId === hostId),
    groupsByKey: {},
    accessRequests: {},
    epoch: 'e1',
    readAt: 1
  })
  return homeBotRows({
    hosts: order.map((id) => ({ id, name: id, installationId: `install-${id}` })),
    hostStates: Object.fromEntries(order.map((id) => [id, 'connected' as const])),
    unreachableHosts: new Set(),
    botsByHost: Object.fromEntries(order.map((id) => [id, read(id)])),
    freshHosts: new Set(order),
    kept: {},
    hydrated: new Set(order),
    worktreeInfo: {},
    now: 2000,
    t
  })
}

/** Each folder as `desktop/id` with its bots' names, then the bots in none. */
function placed(bots: ReturnType<typeof home>) {
  const titles = new Map(bots.rows.map((row) => [row.key, row.title]))
  const folders = homeBotFolders(bots.folderSource)
  const filed = folders.flatMap((folder) => folder.keys)
  expect(new Set(filed).size).toBe(filed.length)
  expect(titles.size).toBe(bots.rows.length)
  return {
    folders: Object.fromEntries(
      folders.map(({ id, keys }) => [id, keys.map((key) => titles.get(key)).sort()])
    ),
    loose: bots.rows.flatMap((row) => (filed.includes(row.key) ? [] : [row.title])).sort()
  }
}

const studio = (folders?: Folders) =>
  computer('studio', LOCAL_EXECUTION_HOST_ID, 'install-studio', ['chief'], folders)
const air = (folders?: Folders) =>
  computer('air', LOCAL_EXECUTION_HOST_ID, 'install-air', ['notes'], folders)
const studioRelay = computer('studio', STUDIO_SERVER, 'install-server', ['triage', 'deploy'])
const airRelay = computer('air', AIR_SERVER, 'install-server', ['triage', 'deploy'])

it('retains the ancestor of a folder that owns a bot through a relayed computer', () => {
  const bots = home(
    ['studio', 'air'],
    [
      studio(),
      air({ Work: ['folder:remote'], Remote: [`${AIR_SERVER}/triage`] }),
      studioRelay,
      airRelay
    ]
  )
  const triage = bots.rows.find((row) => row.title === 'triage')
  expect(triage).toBeDefined()
  expect(homeBotFolders(bots.folderSource).map(({ id, keys }) => [id, keys])).toEqual([
    ['air/work', ['folder:air/remote']],
    ['air/remote', [triage?.key]]
  ])
})

it('searches folded folder descendants in flat row order without matching another host', () => {
  const bots = home(
    ['studio', 'air'],
    [
      studio({ Other: ['folder:remote'], Remote: ['local/chief'] }),
      air({
        'Engineering Work': ['folder:remote'],
        Remote: ['folder:work-api'],
        'Work-API': [`${AIR_SERVER}/triage`]
      }),
      studioRelay,
      airRelay
    ]
  )
  const folders = homeBotFolders(bots.folderSource).map((folder) => ({ ...folder, folded: true }))

  expect(filterHomeBotRows(bots.rows, 'engineering', folders).map(({ title }) => title)).toEqual([
    'triage'
  ])
  expect(filterHomeBotRows(bots.rows, ' WORK ', folders).map(({ title }) => title)).toEqual([
    'triage'
  ])
})

it('finds separately listed entries through a pruned branch on the same computer', () => {
  const bots = home(
    ['studio', 'air'],
    [
      studio({ Engineering: ['folder:api'], Api: ['local/chief'] }),
      computer(
        'air',
        LOCAL_EXECUTION_HOST_ID,
        'install-air',
        ['notes', 'review', 'standup', 'ops'],
        {
          Engineering: ['folder:backend', 'folder:web', 'folder:operations'],
          Backend: ['folder:api'],
          Api: ['local/notes', 'local/review'],
          Web: ['local/standup'],
          Operations: ['local/ops']
        }
      )
    ]
  )
  const folders = homeBotFolders(bots.folderSource)
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const pinned = bots.rows.find(({ title }) => title === 'notes')!.key
  const asking = bots.rows.find(({ title }) => title === 'review')!.key
  const otherHost = bots.rows.find(({ title }) => title === 'chief')!.key
  const operations = byId.get('air/operations')!.pinKey
  const separate = new Set([pinned, asking, otherHost, operations])
  const shownFolders = folders.map((folder) => ({
    ...folder,
    keys: folder.keys.filter((key) => key !== 'folder:air/operations')
  }))
  const keptRoots = new Set(['air/engineering', 'air/operations'])
  const { folders: arranged } = arrangeByFolders(
    bots.rows.filter(({ key }) => !separate.has(key)),
    { folders: shownFolders },
    ({ key }) => key,
    keptRoots
  )
  const root = arranged.find(({ id }) => id === 'air/engineering')!
  expect(root.children.map(({ id }) => id)).toEqual(['air/web'])
  expect(separatelyListedFolderKeys(byId.get(root.id)!, root.children, byId, separate)).toEqual([
    pinned,
    asking,
    operations
  ])
})

it('keeps one folder across a desktop and its server, whichever desktop relays the server', () => {
  const answers = [
    studio(),
    air({ Work: ['local/notes', `${AIR_SERVER}/triage`] }),
    studioRelay,
    airRelay
  ]
  const expected = {
    folders: { 'air/work': ['notes', 'triage'] },
    loose: ['chief', 'deploy']
  }
  expect(placed(home(['studio', 'air'], answers))).toEqual(expected)
  expect(placed(home(['air', 'studio'], answers))).toEqual(expected)
})

it("prefers the bot's own computer, and leaves it loose when two others disagree", () => {
  const server = (folders?: Folders) =>
    computer('server', LOCAL_EXECUTION_HOST_ID, 'install-server', ['triage', 'deploy'], folders)
  const claims = [
    studio({ Work: ['local/chief', `${STUDIO_SERVER}/triage`, `${STUDIO_SERVER}/deploy`] }),
    air({ Work: ['local/notes', `${AIR_SERVER}/triage`, `${AIR_SERVER}/deploy`] }),
    studioRelay,
    airRelay
  ]
  for (const order of [
    ['studio', 'air', 'server'],
    ['server', 'air', 'studio']
  ]) {
    // Two desktops' folders that share a name stay two folders.
    expect(placed(home(order, [...claims, server({ Ops: ['local/triage'] })]))).toEqual({
      folders: { 'studio/work': ['chief'], 'air/work': ['notes'], 'server/ops': ['triage'] },
      loose: ['deploy']
    })
  }
})
