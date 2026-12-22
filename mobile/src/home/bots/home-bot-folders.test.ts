// Home is one list, so a desktop's folder holds bots from every computer, each bot in one place.
import { expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../src/shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { hostBotsKey } from '../../bots/host-bots-read'
import { phoneBotSchema } from '../../bots/host-bots-operations'
import type { Translate } from '../../i18n/mobile-i18n'
import { homeBotFolders, placeHomeBotRows } from './home-bot-folders'
import { compareHomeBotRows, homeBotRows } from './home-bot-rows'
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
  folders?: Folders,
  pinned: readonly string[] = []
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
          google: false,
          ...(pinned.includes(id) ? { pinnedAt: 5 } : {})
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
            folders: {
              folders: Object.entries(folders).map(([name, keys]) => ({
                id: name.toLowerCase(),
                name,
                folded: false,
                keys: [...keys]
              }))
            }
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

it('lists a pinned bot once, above the folders, and back in its folder when unpinned', () => {
  const list = (pinned: readonly string[]) => {
    const bots = home(
      ['studio'],
      [
        computer(
          'studio',
          LOCAL_EXECUTION_HOST_ID,
          'install-studio',
          ['chief', 'notes', 'deploy'],
          { Work: ['local/chief', 'local/notes'] },
          pinned
        )
      ]
    )
    const folders = homeBotFolders(bots.folderSource)
    const titles = (rows: readonly { title: string }[]) => rows.map((row) => row.title)
    const place = placeHomeBotRows(bots.rows, folders)
    return {
      pinned: titles(place.pinned),
      folders: place.folders.map((folder) => [folder.name, ...titles(folder.rows)]),
      loose: titles(place.loose),
      // What the desktop filed, which a search by folder name still reads.
      filed: folders.map((folder) => folder.keys.length)
    }
  }
  expect(list(['chief', 'deploy'])).toEqual({
    pinned: ['chief', 'deploy'],
    folders: [['Work', 'notes']],
    loose: [],
    filed: [2]
  })
  expect(list([])).toEqual({
    pinned: [],
    folders: [['Work', 'chief', 'notes']],
    loose: ['deploy'],
    filed: [2]
  })
})

/** The studio's `chief` (pinned, filed), `deploy` (pinned) and `notes`, in Home's own order. */
function pinnedHome(state: Record<string, { activityAt: number; needsYou: number }>) {
  const bots = home(
    ['studio'],
    [
      computer(
        'studio',
        LOCAL_EXECUTION_HOST_ID,
        'install-studio',
        ['chief', 'deploy', 'notes'],
        { Work: ['local/chief'] },
        ['chief', 'deploy']
      )
    ]
  )
  return {
    rows: bots.rows.map((row) => ({ ...row, ...state[row.title] })).sort(compareHomeBotRows),
    folders: homeBotFolders(bots.folderSource)
  }
}

it('lists the pinned newest first, whatever count Home sorts them by', () => {
  const { rows, folders } = pinnedHome({
    chief: { activityAt: 10, needsYou: 2 },
    deploy: { activityAt: 20, needsYou: 0 }
  })
  expect(rows[0]?.title).toBe('chief')
  expect(placeHomeBotRows(rows, folders).pinned.map((row) => row.title)).toEqual([
    'deploy',
    'chief'
  ])
})

it('gives a pinned bot that asks no place here, and its place back once answered', () => {
  const { rows, folders } = pinnedHome({
    chief: { activityAt: 20, needsYou: 1 },
    deploy: { activityAt: 10, needsYou: 0 }
  })
  const listed = (asking: ReadonlySet<string>) => {
    const place = placeHomeBotRows(rows, folders, asking)
    return [...place.pinned, ...place.folders.flatMap((folder) => folder.rows), ...place.loose].map(
      (row) => row.title
    )
  }
  const chief = rows.filter((row) => row.title === 'chief').map((row) => row.key)
  expect(listed(new Set(chief))).toEqual(['deploy', 'notes'])
  expect(listed(new Set())).toEqual(['chief', 'deploy', 'notes'])
})
