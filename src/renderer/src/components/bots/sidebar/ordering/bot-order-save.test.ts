// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import type { Bot } from '../../../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { sortBotsBySidebarOrder } from '../../../../../../shared/bots/workspaces/bot-homes'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { saveBotOrder } from './bot-order-save'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ordering reads only these fields.
const never = [...'ABCD'].map((id, index) => ({
  id,
  name: id,
  hostId: 'local',
  folderWorkspaceId: `home-${id}`,
  members: [],
  createdAt: 100 - index
})) as unknown as Bot[]
const entriesOn = (hostId: ExecutionHostId, bots: readonly Bot[]): BotSidebarSelectionEntry[] =>
  bots.map((bot) => ({
    id: `${hostId}/${bot.id}`,
    kind: 'bot',
    bot: stampBotHost(hostId, bot),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ordering reads only the home's id and host.
    home: { id: bot.folderWorkspaceId, executionHostId: hostId } as FolderWorkspace
  }))
const entries = entriesOn('local', never)

let host: Bot[]
let groupsAnswer: boolean
const order = () =>
  sortBotsBySidebarOrder(host)
    .map(({ id }) => id)
    .join('')
const rank = (id: string, sidebarOrder: number) => {
  host = host.map((bot) => (bot.id === id ? { ...bot, sidebarOrder } : bot))
}

beforeEach(() => {
  host = never
  groupsAnswer = true
  const hosts = [{ hostId: 'local' as const, state: 'live' as const }]
  setBotHostListing({ hosts, updateNeeded: [] }, undefined, true)
  publishBots(never, { threadReplies: false, webhooks: undefined })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('api', {
    runtime: {
      call: async ({ method, params }: { method: string; params: unknown }) => {
        if (method === 'bots.groups.list') {
          return groupsAnswer
            ? { ok: true, result: { groups: [] } }
            : { ok: false, error: { code: 'unavailable', message: 'unavailable' } }
        }
        if (method === 'bots.update') {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the order save sends exactly this.
          const { botId, updates } = params as { botId: string; updates: { sidebarOrder: number } }
          rank(botId, updates.sidebarOrder)
          return { ok: true, result: { bot: host.find(({ id }) => id === botId) } }
        }
        return { ok: true, result: { bots: host } }
      }
    }
  })
})
afterEach(() => {
  setBotHostListing({ hosts: [], updateNeeded: [] })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('writes nothing for bots elsewhere while some lists are missing', async () => {
  groupsAnswer = false

  await saveBotOrder(['local/D', 'local/B'], entries)

  expect(host.filter(({ sidebarOrder }) => sidebarOrder !== undefined).map(({ id }) => id)).toEqual(
    ['B', 'D']
  )
})

it('builds on what another window saved, though this window has not heard of it', async () => {
  // The other window swapped A and C.
  for (const [index, id] of [...'CBAD'].entries()) {
    rank(id, index)
  }

  await saveBotOrder(['local/D', 'local/B'], entries)

  expect(order()).toBe('CDAB')
})

it('replays only the moved bot when the list it was dragged in is out of date', async () => {
  // The other window swapped A and C; here the whole list is shown in its old order.
  for (const [index, id] of [...'CBAD'].entries()) {
    rank(id, index)
  }

  await saveBotOrder(['local/A', 'local/D', 'local/B', 'local/C'], entries, 'local/D')

  expect(order()).toBe('CDBA')
})

it('saves a move while another computer never answers, wherever the moved bot lives', async () => {
  const other = 'runtime:other' as const
  const hosts = (['local', other] as const).map((hostId) => ({ hostId, state: 'live' as const }))
  setBotHostListing({ hosts, updateNeeded: [] }, undefined, true)
  for (const [index, id] of [...'ABCD'].entries()) {
    rank(id, index)
  }
  const remote = { ...never[0]!, id: 'R', folderWorkspaceId: 'home-R', sidebarOrder: 4 }
  publishBots([remote], { threadReplies: false, webhooks: undefined }, other)
  const savedThere = vi.fn()
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: {
      getStatus: async () => createCompatibleRuntimeStatusResponse('other'),
      call: async ({ method, params }: { method: string; params: unknown }) => {
        if (method === 'status.get') {
          return createCompatibleRuntimeStatusResponse('other')
        }
        if (method === 'bots.update') {
          savedThere(params)
        }
        return new Promise(() => {})
      }
    }
  })
  const known = [...entries, ...entriesOn(other, [remote])]

  const localMove = ['local/B', 'local/A', 'local/C', 'local/D', `${other}/R`]
  void saveBotOrder(localMove, known, 'local/B')
  await vi.waitFor(() => expect(order()).toBe('BACD'))
  expect(savedThere).not.toHaveBeenCalled()

  const remoteMove = ['local/B', 'local/A', 'local/C', `${other}/R`, 'local/D']
  void saveBotOrder(remoteMove, known, `${other}/R`)
  await vi.waitFor(() =>
    expect(savedThere).toHaveBeenCalledWith({ botId: 'R', updates: { sidebarOrder: 3 } })
  )
})

it('reads the server first in a web window, which lists no local computer', async () => {
  const server = 'runtime:server' as const
  setBotHostListing(
    { hosts: [{ hostId: server, state: 'live' }], updateNeeded: [] },
    undefined,
    true
  )
  publishBots(never, { threadReplies: false, webhooks: undefined }, server)
  const { call } = window.api.runtime
  vi.stubGlobal('api', {
    runtimeEnvironments: {
      getStatus: async () => createCompatibleRuntimeStatusResponse('server'),
      call: async (request: Parameters<typeof call>[0]) =>
        request.method === 'status.get'
          ? createCompatibleRuntimeStatusResponse('server')
          : call(request)
    }
  })
  // Another web window swapped A and C.
  for (const [index, id] of [...'CBAD'].entries()) {
    rank(id, index)
  }

  await saveBotOrder(
    [...'ADBC'].map((id) => `${server}/${id}`),
    entriesOn(server, never),
    `${server}/D`
  )

  expect(order()).toBe('CDBA')
})
