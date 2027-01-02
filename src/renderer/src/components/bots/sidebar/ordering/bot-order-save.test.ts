// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import type { Bot } from '#shared/bot-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { sortBotsBySidebarOrder } from '#shared/bots/workspaces/bot-homes'
import {
  arrangeBotHostSections,
  getBotHostGroupKey,
  spliceBotHostBucketOrder
} from '#shared/bots/sidebar/bot-sidebar-host-grouping'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { saveBotOrder, selectBotOrderKnownEntries } from './bot-order-save'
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

function makeTestBot(id: string, sidebarOrder: number, createdAt: number): Bot {
  return {
    id,
    name: id,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `home-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    sidebarOrder,
    createdAt,
    updatedAt: createdAt
  }
}

function readBotOrderUpdate(
  params: unknown
): { botId: string; updates: { sidebarOrder: number } } | null {
  if (!params || typeof params !== 'object' || !('botId' in params) || !('updates' in params)) {
    return null
  }
  const { botId, updates } = params
  if (
    typeof botId !== 'string' ||
    !updates ||
    typeof updates !== 'object' ||
    !('sidebarOrder' in updates) ||
    typeof updates.sidebarOrder !== 'number'
  ) {
    return null
  }
  return { botId, updates: { sidebarOrder: updates.sidebarOrder } }
}

it('persists Name-sorted collapsed remote host members when saving a spliced host-section order', async () => {
  const remoteHostId = 'runtime:m4' as const
  // Prior Manual order on remote had Z before A; Name view displays A before Z while collapsed.
  let remoteHost: Bot[] = [makeTestBot('Alpha', 3, 100), makeTestBot('Zeta', 2, 99)]
  host = host.slice(0, 2).map((bot, index) => ({ ...bot, sidebarOrder: index }))

  setBotHostListing(
    {
      hosts: [
        { hostId: 'local', state: 'live' },
        { hostId: remoteHostId, state: 'live' }
      ],
      updateNeeded: []
    },
    undefined,
    true
  )
  publishBots(host, { threadReplies: false, webhooks: undefined }, 'local')
  publishBots(remoteHost, { threadReplies: false, webhooks: undefined }, remoteHostId)

  const handleRpc = async ({ method, params }: { method: string; params: unknown }) => {
    if (method === 'status.get') {
      return { ok: true, result: { protocolVersion: 3, runtimeProtocolVersion: 3 } }
    }
    if (method === 'bots.groups.list') {
      return { ok: true, result: { groups: [] } }
    }
    if (method === 'bots.update') {
      const update = readBotOrderUpdate(params)
      if (!update) {
        return { ok: false, error: { code: 'invalid', message: 'invalid params' } }
      }
      if (host.some(({ id }) => id === update.botId)) {
        rank(update.botId, update.updates.sidebarOrder)
        return { ok: true, result: { bot: host.find(({ id }) => id === update.botId) } }
      }
      remoteHost = remoteHost.map((bot) =>
        bot.id === update.botId ? { ...bot, sidebarOrder: update.updates.sidebarOrder } : bot
      )
      return { ok: true, result: { bot: remoteHost.find(({ id }) => id === update.botId) } }
    }
    return { ok: true, result: { bots: host } }
  }

  vi.stubGlobal('api', {
    runtime: { call: handleRpc },
    runtimeEnvironments: { call: handleRpc }
  })

  const localEntries = entriesOn('local', host)
  const remoteEntries = entriesOn(remoteHostId, remoteHost)
  const allEntries = [...localEntries, ...remoteEntries]
  const grouped = arrangeBotHostSections({
    rows: allEntries,
    topCount: 0,
    folderOf: () => undefined,
    hosts: [
      { id: 'local', label: 'Local', kind: 'local', health: 'local' },
      { id: remoteHostId, label: 'Work Mac', kind: 'runtime', health: 'available' }
    ],
    collapsedGroups: new Set([getBotHostGroupKey(remoteHostId)])
  })
  // Visible entries omit the collapsed remote section, matching SidebarBotsSectionContent.
  expect(grouped.visible.map(({ id }) => id)).toEqual(['local/A', 'local/B'])

  const spliced = spliceBotHostBucketOrder({
    bucketOrder: ['local/B', 'local/A'],
    fullSectionedOrder: grouped.sectionedIds,
    bucketKey: getBotHostGroupKey('local'),
    hostSectionById: grouped.hostSectionById
  })
  const known = selectBotOrderKnownEntries({
    visibleEntries: grouped.visible,
    allEntries,
    windowScoped: false,
    hasPinned: false,
    hasHostSections: grouped.sectionedIds.length > 0
  })

  await saveBotOrder(spliced, known)

  expect(sortBotsBySidebarOrder(host).map(({ id }) => id)).toEqual(['B', 'A'])
  expect(sortBotsBySidebarOrder(remoteHost).map(({ id }) => id)).toEqual(['Alpha', 'Zeta'])
})
