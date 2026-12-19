// @vitest-environment happy-dom
// The Hosts filter picks among this account's own computers: a shared agent's host is exempt from
// it, and Hide shared agents drops shared bots (Squads included) while owned bots stay.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { stampBotHostEntries } from '@/lib/bot-catalog-host-entry'
import { offerTeamSharing } from '@/runtime/hosts/shared-bot-hosts/team-sharing-offered.test-fixture'
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import {
  DEFAULT_BOT_SIDEBAR_VIEW,
  type BotSidebarView
} from '../../../../shared/bots/bot-sidebar-view'
import type { BotSquad } from '../../../../shared/bots/bot-squads'
import { sharedBotHostView } from '../../../../shared/bots/shared-bot-hosts'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { useBotSidebarActivity, type BotHomeWorkersEntry } from './use-bot-sidebar-arrangement'
import {
  useBotSidebarSquadRows,
  type DesktopBotSidebarDisplayRow
} from './use-bot-sidebar-squad-rows'

const sharedHostId = toRuntimeExecutionHostId('env-shared-a')
const secondSharedHostId = toRuntimeExecutionHostId('env-shared-b')
const remoteHostId = toRuntimeExecutionHostId('env-remote')

const squads: BotSquad[] = [
  {
    id: 'sq-mixed',
    name: 'Mixed Squad',
    memberKeys: ['local-bot', 'shared-a', 'remote-bot'],
    createdAt: 1
  },
  { id: 'sq-shared-only', name: 'Shared Only', memberKeys: ['shared-b'], createdAt: 2 }
]

function home(id: string, hostId: ExecutionHostId): FolderWorkspace {
  return {
    id,
    projectGroupId: 'project-group',
    name: id,
    folderPath: `/tmp/${id}`,
    executionHostId: hostId,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0
  }
}

function botEntry(id: string, hostId: ExecutionHostId) {
  const [bot] = stampBotHostEntries(hostId, [
    makeTestBot({ id, name: id, folderWorkspaceId: `home-${id}` })
  ])
  return { kind: 'bot' as const, id, bot: bot!, home: home(`home-${id}`, hostId) }
}

const entries = [
  botEntry('local-bot', LOCAL_EXECUTION_HOST_ID),
  botEntry('shared-a', sharedHostId),
  botEntry('shared-b', secondSharedHostId),
  botEntry('remote-bot', remoteHostId)
]
const homeWorkers: BotHomeWorkersEntry[] = entries.map(() => ({
  own: 'inactive',
  workers: [],
  workerStatuses: []
}))
const quietActivity = () => ({ asleep: false, signal: null, activityAt: 0 })

function sharedHost(environmentId: string, botId: string) {
  return sharedBotHostView(
    { environmentId, shareId: `share-${botId}`, botId, botName: botId, ownerName: 'Maya' },
    { link: 'live', accepting: false, holds: false, held: [] }
  )
}

let stopSharing = (): void => {}

beforeEach(async () => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  const sharing = await offerTeamSharing({
    hosts: [sharedHost('env-shared-a', 'shared-a'), sharedHost('env-shared-b', 'shared-b')],
    sharing: true
  })
  stopSharing = sharing.stop
})

afterEach(() => {
  cleanup()
  stopSharing()
  stopSharing = () => {}
})

function setFilters(view: Partial<BotSidebarView>, visibleHostIds: ExecutionHostId[] | null): void {
  useAppStore.setState({
    botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, ...view },
    botsVisibleHostIds: visibleHostIds,
    botSquads: squads,
    botSquadFolds: {}
  })
}

function renderRows(): DesktopBotSidebarDisplayRow[] {
  return renderHook(() => useBotSidebarSquadRows(entries, new Map(), quietActivity)).result.current
}

function squadMemberIds(rows: DesktopBotSidebarDisplayRow[], squadId: string): string[] {
  const squad = rows.find((row) => row.kind === 'squad' && row.squad.id === squadId)
  return squad?.kind === 'squad' ? squad.members.map((member) => member.id) : []
}

function hasSquad(rows: DesktopBotSidebarDisplayRow[], squadId: string): boolean {
  return rows.some((row) => row.kind === 'squad' && row.squad.id === squadId)
}

describe('useBotSidebarSquadRows host and sharing filters', () => {
  it('keeps shared bots in their Squad when the Hosts filter picks an owned computer', () => {
    setFilters({}, [LOCAL_EXECUTION_HOST_ID])
    const rows = renderRows()
    expect(squadMemberIds(rows, 'sq-mixed')).toEqual(['local-bot', 'shared-a'])
    expect(squadMemberIds(rows, 'sq-shared-only')).toEqual(['shared-b'])
    expect(rows.some((row) => row.id === 'remote-bot')).toBe(false)
  })

  it('hides shared bots in Squads when Hide shared agents is on, and drops a Squad left empty', () => {
    setFilters({ hideSharedBots: true }, null)
    const rows = renderRows()
    expect(squadMemberIds(rows, 'sq-mixed')).toEqual(['local-bot', 'remote-bot'])
    expect(hasSquad(rows, 'sq-shared-only')).toBe(false)
    expect(rows.some((row) => row.id === 'remote-bot')).toBe(true)
  })

  it('keeps owned local bots and hides shared ones when both filters are on', () => {
    setFilters({ hideSharedBots: true }, [LOCAL_EXECUTION_HOST_ID])
    const rows = renderRows()
    expect(squadMemberIds(rows, 'sq-mixed')).toEqual(['local-bot'])
    expect(hasSquad(rows, 'sq-shared-only')).toBe(false)
    expect(rows.some((row) => row.id === 'remote-bot')).toBe(false)
  })

  it('re-filters Squad rows when shared-host membership changes while anyShared stays true', async () => {
    stopSharing()
    const hostA = sharedHost('env-shared-a', 'shared-a')
    const sharing = await offerTeamSharing({ hosts: [hostA], sharing: true })
    stopSharing = sharing.stop
    setFilters({}, [LOCAL_EXECUTION_HOST_ID])
    // Kept identical across rerenders, so only the shared-host catalog can invalidate the rows.
    const factsByBotKey = new Map()
    const { result } = renderHook(() =>
      useBotSidebarSquadRows(entries, factsByBotKey, quietActivity)
    )
    expect(hasSquad(result.current, 'sq-shared-only')).toBe(false)

    // A second shared host joins: anyShared was already true, but hostB is now exempt from Hosts.
    act(() =>
      sharing.publish({
        hosts: [hostA, sharedHost('env-shared-b', 'shared-b')],
        sharing: true
      })
    )
    expect(squadMemberIds(result.current, 'sq-shared-only')).toEqual(['shared-b'])

    // It leaves again: hostB is back under the Hosts filter, which only lists this computer.
    act(() => sharing.publish({ hosts: [hostA], sharing: true }))
    expect(hasSquad(result.current, 'sq-shared-only')).toBe(false)
  })
})

const group = (id: string, createdAt: number): BotGroup => ({
  id,
  name: id,
  hostId: 'local',
  revision: 1,
  createdAt,
  folder: id,
  folderWorkspaceId: `home-${id}`,
  replyMode: { kind: 'mentions' },
  members: [{ botId: 'idle', sessionId: `room-${id}` }]
})

it("ranks groups in Agent Activity by their home's unread and their room's turns", () => {
  useAppStore.setState({
    botSidebarView: { ...useAppStore.getState().botSidebarView, sortBy: 'smart' }
  })
  // Saved and recency order is the reverse of the expected rank.
  const entries = [
    {
      kind: 'bot' as const,
      id: 'local:idle',
      bot: makeTestBot({ id: 'idle', hostId: 'local', createdAt: 3000 }),
      home: makeFolderWorkspace({ id: 'home-idle' })
    },
    {
      kind: 'group' as const,
      id: 'local:room',
      group: group('room', 2000),
      home: makeFolderWorkspace({ id: 'home-room' })
    },
    {
      kind: 'group' as const,
      id: 'local:unread',
      group: group('unread', 1000),
      home: makeFolderWorkspace({ id: 'home-unread', isUnread: true })
    }
  ]
  const asleepIds = new Set<string>()
  const sortSignals = new Map()
  const factsByBotKey = new Map()
  const { result } = renderHook(() => {
    const activityOf = useBotSidebarActivity(entries, homeWorkers, asleepIds, sortSignals)
    return useBotSidebarSquadRows(entries, factsByBotKey, activityOf)
  })
  expect(result.current.map(({ id }) => id)).toEqual(['local:unread', 'local:idle', 'local:room'])

  act(() => {
    useAppStore
      .getState()
      .setAgentStatus(
        chatPaneKey('room-room'),
        { state: 'working', prompt: 'ship it', agentType: 'claude' },
        'Claude'
      )
  })
  expect(result.current.map(({ id }) => id)).toEqual(['local:unread', 'local:room', 'local:idle'])
})
