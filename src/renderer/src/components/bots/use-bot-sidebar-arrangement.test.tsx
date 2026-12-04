// @vitest-environment happy-dom
// The Hosts filter picks among this account's own computers: a shared agent's host is exempt from
// it, and Hide shared agents drops shared bots (Squads included) while owned bots stay.
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { stampBotHostEntries } from '@/lib/bot-catalog-host-entry'
import { offerTeamSharing } from '@/runtime/hosts/shared-bot-hosts/team-sharing-offered.test-fixture'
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
import {
  useBotSidebarSquadRows,
  type BotHomeWorkersEntry,
  type DesktopBotSidebarDisplayRow
} from './use-bot-sidebar-arrangement'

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
  return renderHook(() => useBotSidebarSquadRows(entries, homeWorkers, new Map(), new Set())).result
    .current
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
})
