import { useState } from 'react'
import { DndContext } from '@dnd-kit/core'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AppState } from '@/store/types'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { Tab, TabFolder } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import TabBar from '../TabBar'
import { TabFolderRailHost } from './tab-folder-rail-host'

const WORKSPACE_ID = 'tab-folder-rail-fixture'
const GROUP_ID = 'tab-folder-rail-group'
const LEAF = '00000000-0000-4000-8000-000000000001'
const noop = (): void => {}

type Seat = {
  title: string
  status?: Partial<AgentStatusEntry>
  unread?: boolean
}

// One folder per row of states, so a chip shows them next to the strip's own tabs.
const FOLDERS: { id: string; name: string; seats: Seat[] }[] = [
  {
    id: 'live',
    name: 'Live',
    seats: [
      { title: 'Worker: parser', status: { state: 'working' } },
      { title: 'Worker: schema', status: { state: 'blocked' } },
      { title: 'Worker: CI watch', status: { state: 'working', workingMode: 'monitoring' } }
    ]
  },
  {
    id: 'settled',
    name: 'Settled',
    seats: [
      { title: 'Worker: docs', status: { state: 'done' }, unread: true },
      {
        title: 'Worker: build',
        status: {
          state: 'done',
          mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 0 }
        }
      },
      { title: 'Worker: idle shell' }
    ]
  },
  {
    id: 'crew',
    name: 'Crew of five',
    seats: [
      { title: 'Crew 1', status: { state: 'working' } },
      { title: 'Crew 2', status: { state: 'done' }, unread: true },
      { title: 'Crew 3' },
      { title: 'Crew 4' },
      { title: 'Crew 5' }
    ]
  },
  {
    id: 'quiet',
    name: 'Quiet four',
    seats: [{ title: 'Quiet 1' }, { title: 'Quiet 2' }, { title: 'Quiet 3' }, { title: 'Quiet 4' }]
  }
]

const SEATS = FOLDERS.flatMap((folder) =>
  folder.seats.map((seat, index) => ({ ...seat, id: `${folder.id}-${index}` }))
)
const TAB_IDS = SEATS.map((seat) => seat.id)

function railStore(active: string): Partial<AppState> {
  const now = Date.now()
  const unifiedTabs: Tab[] = SEATS.map((seat, index) => ({
    id: seat.id,
    entityId: seat.id,
    groupId: GROUP_ID,
    worktreeId: WORKSPACE_ID,
    contentType: 'terminal',
    label: seat.title,
    customLabel: null,
    color: null,
    sortOrder: index,
    createdAt: 0
  }))
  const folders: TabFolder[] = FOLDERS.map((folder) => ({
    id: folder.id,
    name: folder.name,
    tabIds: folder.seats.map((_, index) => `${folder.id}-${index}`)
  }))
  const statuses = SEATS.flatMap((seat) => {
    if (!seat.status) {
      return []
    }
    const paneKey = `${seat.id}:${LEAF}`
    const entry: AgentStatusEntry = {
      paneKey,
      worktreeId: WORKSPACE_ID,
      state: 'working',
      prompt: '',
      updatedAt: now,
      stateStartedAt: now,
      stateHistory: [],
      agentType: 'claude',
      ...seat.status
    }
    return [[paneKey, entry] as const]
  })
  return {
    unifiedTabsByWorktree: { [WORKSPACE_ID]: unifiedTabs },
    groupsByWorktree: {
      [WORKSPACE_ID]: [
        {
          id: GROUP_ID,
          worktreeId: WORKSPACE_ID,
          activeTabId: active,
          tabOrder: TAB_IDS,
          folders
        }
      ]
    },
    agentStatusByPaneKey: acceptedAgentStatuses(statuses),
    unreadAgentCompletionPanes: Object.fromEntries(
      SEATS.flatMap((seat) => (seat.unread ? [[`${seat.id}:${LEAF}`, true]] : []))
    )
  }
}

function RailAndStrip({ active }: { active: string }): React.JSX.Element {
  const [activeTabId, setActiveTabId] = useState(active)
  const [railHost, setRailHost] = useState<HTMLDivElement | null>(null)
  const tabs: TerminalTab[] = SEATS.map((seat, index) => ({
    id: seat.id,
    worktreeId: WORKSPACE_ID,
    ptyId: null,
    title: seat.title,
    customTitle: null,
    color: null,
    sortOrder: index,
    createdAt: 0,
    launchAgent: 'claude'
  }))
  return (
    <DndContext>
      <div className="bg-tab-bar">
        <div
          ref={setRailHost}
          className="flex h-(--workspace-tab-row-height) items-center border-b border-strip-border px-2"
        />
        <div className="@container/tab-strip h-(--workspace-tab-row-height) border-b border-strip-border">
          <TabFolderRailHost value={railHost}>
            <TabBar
              tabs={tabs}
              activeTabId={activeTabId}
              activeTabType="terminal"
              worktreeId={WORKSPACE_ID}
              groupId={GROUP_ID}
              tabBarOrder={TAB_IDS}
              expandedPaneByTabId={{}}
              showAgentLaunchItems={false}
              onActivate={setActiveTabId}
              onClose={noop}
              onCloseOthers={noop}
              onCloseToRight={noop}
              onCloseToLeft={noop}
              onNewTerminalTab={noop}
              onNewBrowserTab={noop}
              onSetCustomTitle={noop}
              onSetTabColor={noop}
              onTogglePaneExpand={noop}
            />
          </TabFolderRailHost>
        </div>
      </div>
    </DndContext>
  )
}

const hoverChip = async (frame: HTMLElement, key: string): Promise<void> => {
  const chip = frame.querySelector<HTMLElement>(`[data-tab-folder-chip="${key}"]`)
  chip?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
  await new Promise((resolve) => setTimeout(resolve, 400))
}

/** Each chip: its tab count and one rolled-up status. Live's tabs below: working, needs input, monitoring. */
export const liveStates = defineFixture({
  width: 1280,
  store: railStore('live-0'),
  render: () => <RailAndStrip active="live-0" />
})

/** Settled's tabs below: unread done, failed, idle. */
export const settledStates = defineFixture({
  width: 1280,
  store: railStore('settled-0'),
  render: () => <RailAndStrip active="settled-0" />
})

export const liveList = defineFixture({
  width: 1280,
  store: railStore('settled-0'),
  render: () => <RailAndStrip active="settled-0" />,
  interact: (frame) => hoverChip(frame, 'live')
})

export const settledList = defineFixture({
  width: 1280,
  store: railStore('live-0'),
  render: () => <RailAndStrip active="live-0" />,
  interact: (frame) => hoverChip(frame, 'settled')
})

/** A big group's list still names each tab's own state. */
export const crewList = defineFixture({
  width: 1280,
  store: railStore('live-0'),
  render: () => <RailAndStrip active="live-0" />,
  interact: (frame) => hoverChip(frame, 'crew')
})
