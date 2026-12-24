import { useState } from 'react'
import { DndContext } from '@dnd-kit/core'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AppState } from '@/store/types'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { Tab, TabFolder } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import TabBar from '../TabBar'

const WORKSPACE_ID = 'tab-folder-label-fixture'
const GROUP_ID = 'tab-folder-label-group'
const LEAF = '00000000-0000-4000-8000-000000000001'
const noop = (): void => {}

type Seat = {
  title: string
  status?: Partial<AgentStatusEntry>
  unread?: boolean
}

// One folder per kind of state, so a collapsed label's rollup can be checked against its list.
const FOLDERS: { id: string; name: string; color: string; seats: Seat[] }[] = [
  {
    id: 'live',
    name: 'Live',
    color: '#3b82f6',
    seats: [
      { title: 'Worker: parser', status: { state: 'working' } },
      { title: 'Worker: schema', status: { state: 'blocked' } },
      { title: 'Worker: CI watch', status: { state: 'working', workingMode: 'monitoring' } }
    ]
  },
  {
    id: 'settled',
    name: 'Settled',
    color: '#22c55e',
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
    color: '#f97316',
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
    color: '#eab308',
    seats: [{ title: 'Quiet 1' }, { title: 'Quiet 2' }, { title: 'Quiet 3' }, { title: 'Quiet 4' }]
  }
]

const SEATS = FOLDERS.flatMap((folder) =>
  folder.seats.map((seat, index) => ({ ...seat, id: `${folder.id}-${index}` }))
)
const ALL_SEATS: (Seat & { id: string })[] = [...SEATS, { id: 'loose', title: 'Ungrouped shell' }]
const TAB_IDS = [...SEATS.map((seat) => seat.id), 'loose']

function labelStore(active: string, collapsed: readonly string[]): Partial<AppState> {
  const now = Date.now()
  const unifiedTabs: Tab[] = ALL_SEATS.map((seat, index) => ({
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
    color: folder.color,
    ...(collapsed.includes(folder.id) ? { collapsed: true } : {}),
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

function Strip({ active }: { active: string }): React.JSX.Element {
  const [activeTabId, setActiveTabId] = useState(active)
  const tabs: TerminalTab[] = ALL_SEATS.map((seat, index) => ({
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
        <div className="@container/tab-strip h-(--workspace-tab-row-height) border-b border-strip-border">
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
        </div>
      </div>
    </DndContext>
  )
}

const hoverLabel = async (frame: HTMLElement, key: string): Promise<void> => {
  const label = frame.querySelector<HTMLElement>(`[data-tab-folder-label="${key}"]`)
  label?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
  await new Promise((resolve) => setTimeout(resolve, 600))
}

const ALL = FOLDERS.map((folder) => folder.id)

/** Two open folders between two folded ones, and a tab in none. */
export const mixed = defineFixture({
  width: 1500,
  store: labelStore('live-0', ['crew', 'quiet']),
  render: () => <Strip active="live-0" />
})

/** Only labels and the ungrouped tab. */
export const collapsed = defineFixture({
  width: 900,
  store: labelStore('loose', ALL),
  render: () => <Strip active="loose" />
})

/** The active tab stays beside its folded label. */
export const collapsedAroundActive = defineFixture({
  width: 900,
  store: labelStore('settled-1', ALL),
  render: () => <Strip active="settled-1" />
})

/** A folded folder's list names each tab's own state. */
export const collapsedList = defineFixture({
  width: 900,
  store: labelStore('loose', ALL),
  render: () => <Strip active="loose" />,
  interact: (frame) => hoverLabel(frame, 'live')
})

/** Labels keep their width as a crowded strip scrolls. */
export const narrow = defineFixture({
  width: 520,
  store: labelStore('live-0', ['quiet']),
  render: () => <Strip active="live-0" />
})
