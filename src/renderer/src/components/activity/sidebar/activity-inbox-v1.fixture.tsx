// Design preview for docs/activity-center-design.md (Activity inbox v1), drawn with the real app rail
// (including its Activity button and dot), sidebar section headers and the inbox's own flat list of rows
// and its empty state. v1 is for the experimental app rail only.
import React from 'react'
import { DndContext } from '@dnd-kit/core'
import { Bell, CheckCheck, FolderPlus, ListFilter, Plus } from 'lucide-react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { AppRail } from '../../app-rail/AppRail'
import { SidebarSectionHeader } from '../../sidebar/SidebarSectionHeader'
import {
  SidebarActivityBadge,
  useSidebarActivitySummary,
  type SidebarActivityCounts
} from './sidebar-activity-badge'
import { INBOX_ENTRIES, THREADS, now } from './activity-inbox-v1-data-fixture'
import { STUDIO_HOST } from './activity-inbox-messages-data-fixture'
import { ActivityInboxMessagesReadFailed } from '../inbox/ActivityInboxMessagesReadFailed'
import { ActivityInboxEmpty } from '../inbox/ActivityInboxEmpty'
import { ActivityInboxGuide } from '../inbox/ActivityInboxGuide'
import { ActivityInboxEntryRow } from '../inbox/activity-inbox-entries'
import { ActivityInboxViewSwitch } from '../inbox/ActivityInboxViewSwitch'
import { matchesActivityInboxView } from '../inbox/activity-inbox-filters'
import type { ActivityInboxView } from '#shared/agent-status/presentation/agents-view-thread-filters'
import type { OwnerMessageHost } from '@/lib/owner-messages/owner-message-hosts'
import { ActivityInboxToolbar } from '../inbox/ActivityInboxToolbar'
import { ActivityInboxRowHandlersContext } from '../inbox/ActivityInboxRowControls'
import { createActivityInboxSelection } from '../inbox/activity-inbox-selection'
import { orderActivityInboxEntries } from '../inbox/activity-inbox-order'
import {
  hasReadState,
  isActivityInboxEntryPickable,
  needsActivityInboxAttention
} from '../inbox/activity-inbox-entry-state'

function HeaderIcon({ children }: { children: React.ReactNode }) {
  return (
    <Button type="button" variant="ghost-muted" size="icon-xs">
      {children}
    </Button>
  )
}

/** While Activity is open it owns the sidebar body under its own header; Bots and Projects are hidden. */
function ActivityHeader() {
  return (
    <DndContext>
      <SidebarSectionHeader
        title="Activity"
        sectionId="activity"
        actions={
          <HeaderIcon>
            <CheckCheck className="size-3.5" />
          </HeaderIcon>
        }
      />
    </DndContext>
  )
}

/** The Projects header: with no bell in v1; `todayBadge` draws today's bell for comparison. */
function ProjectsHeader({ todayBadge }: { todayBadge?: React.ReactNode }) {
  return (
    <DndContext>
      <SidebarSectionHeader
        title="Projects"
        sectionId="projects"
        fold={{ collapsed: false, label: 'Collapse Projects', onToggle: () => {} }}
        actions={
          <>
            {todayBadge ? (
              <Button type="button" variant="ghost-muted" size="icon-xs" className="relative">
                <Bell className="size-3.5" />
                <span className="pointer-events-none absolute inset-0">{todayBadge}</span>
              </Button>
            ) : null}
            <HeaderIcon>
              <ListFilter className="size-3.5" />
            </HeaderIcon>
            <HeaderIcon>
              <FolderPlus className="size-3.5" strokeWidth={2.25} />
            </HeaderIcon>
            <HeaderIcon>
              <Plus className="size-3.5" />
            </HeaderIcon>
          </>
        }
      />
    </DndContext>
  )
}

function BotsHeader() {
  return (
    <DndContext>
      <SidebarSectionHeader
        title="Bots"
        sectionId="bots"
        fold={{ collapsed: true, label: 'Expand Bots', onToggle: () => {} }}
        actions={
          <HeaderIcon>
            <Plus className="size-3.5" />
          </HeaderIcon>
        }
      />
    </DndContext>
  )
}

const noop = (): void => {}

/** The inbox as ActivityInbox draws it: the toolbar, then one flat list, newest first; read rows stay at a
 *  lighter title weight. */
const NO_PICKS: readonly string[] = []

function InboxPreview({
  picked = NO_PICKS,
  unreadsOnly = false,
  view = 'all',
  guide = false,
  failedHosts
}: {
  guide?: boolean
  view?: ActivityInboxView
  failedHosts?: readonly OwnerMessageHost[]
  picked?: readonly string[]
  unreadsOnly?: boolean
}) {
  const [handlers] = React.useState(() => {
    const selection = createActivityInboxSelection()
    selection.set(picked)
    return { selection, toggleRead: noop, clear: noop }
  })
  const ordered = orderActivityInboxEntries(INBOX_ENTRIES).filter((entry) =>
    matchesActivityInboxView(entry, view)
  )
  const shown = unreadsOnly ? ordered.filter(needsActivityInboxAttention) : ordered
  const pickable = shown.filter(isActivityInboxEntryPickable)
  const pickedEntries = pickable.filter((entry) => picked.includes(entry.key))
  return (
    <>
      <ActivityInboxViewSwitch
        view={view}
        onChange={noop}
        onShowGuide={view === 'messages' ? noop : undefined}
      />
      {failedHosts ? <ActivityInboxMessagesReadFailed hosts={failedHosts} /> : null}
      <ActivityInboxToolbar
        pickedCount={pickedEntries.length}
        pickableCount={pickable.length}
        readCount={pickable.filter((entry) => hasReadState(entry) && entry.read).length}
        pickedHasRead={pickedEntries.some((entry) => hasReadState(entry) && entry.read)}
        pickedHasUnread={pickedEntries.some((entry) => hasReadState(entry) && !entry.read)}
        pickedHasClearable={pickedEntries.length > 0}
        unreadsOnly={unreadsOnly}
        onUnreadsOnlyChange={noop}
        statusFilter="all"
        onStatusFilterChange={view === 'messages' ? undefined : noop}
        searchQuery=""
        onSearchQueryChange={noop}
        onPickAll={noop}
        onPickPreset={noop}
        onBulk={noop}
      />
      <ActivityInboxRowHandlersContext.Provider value={handlers}>
        <div
          role="list"
          className="group/inbox isolate px-1.5 pb-2"
          data-picking={pickedEntries.length > 0 ? 'true' : undefined}
        >
          {guide ? <ActivityInboxGuide onClose={noop} /> : null}
          {shown.map((entry, index) => (
            <ActivityInboxEntryRow
              key={entry.key}
              entry={entry}
              isFirst={index === 0}
              // The bot item you opened last, drawn as the selected row.
              selected={entry.key === 'item-1'}
              onOpened={noop}
              onOpenThread={noop}
            />
          ))}
        </div>
      </ActivityInboxRowHandlersContext.Provider>
    </>
  )
}

function TodayBadge({ counts }: { counts: SidebarActivityCounts }) {
  return <SidebarActivityBadge summary={useSidebarActivitySummary(counts)} counts={counts} />
}

function SidebarFrame({ children }: { children: React.ReactNode }) {
  return <div className="bg-worktree-sidebar pb-1 text-foreground">{children}</div>
}

// The real rail, with the rail on. `activity` seeds one agent request so the real dot lights.
function railSetup({ body, activity }: { body: 'workspaces' | 'agents'; activity: boolean }) {
  return (): void => {
    const paneKey = 'fixture-tab:00000000-0000-4000-8000-000000000001'
    useAppStore.setState((state): Partial<AppState> => ({
      settings: state.settings
        ? { ...state.settings, experimentalAppRail: true, experimentalActivityCenter: true }
        : state.settings,
      sidebarOpen: true,
      sidebarBody: body,
      activeView: 'terminal' as const,
      ...(activity
        ? {
            tabsByWorktree: {
              'fixture-wt': [
                {
                  ...THREADS[0].tab,
                  id: 'fixture-tab',
                  worktreeId: 'fixture-wt',
                  ptyId: 'fixture-pty'
                }
              ]
            },
            worktreesByRepo: {
              [THREADS[0].worktree.repoId]: [{ ...THREADS[0].worktree, id: 'fixture-wt' }]
            }
          }
        : {}),
      agentStatusByPaneKey: acceptedAgentStatuses(
        activity
          ? [
              [
                paneKey,
                {
                  paneKey,
                  worktreeId: 'fixture-wt',
                  state: 'blocked',
                  prompt: '',
                  updatedAt: now,
                  stateStartedAt: now,
                  stateHistory: [],
                  agentType: 'claude'
                }
              ]
            ]
          : []
      ),
      migrationUnsupportedByPtyId: activity
        ? {
            'fixture-pty': {
              ptyId: 'fixture-pty',
              paneKey,
              reason: 'legacy-numeric-pane-key' as const,
              source: 'local' as const,
              updatedAt: now
            }
          }
        : {}
    }))
  }
}

/** The real rail and the list column beside it, as the app lays them out with the rail on. */
function RailFrame({ height = 720, children }: { height?: number; children?: React.ReactNode }) {
  return (
    <div className="flex bg-worktree-sidebar text-foreground" style={{ height }}>
      {/* The app shell's rail slot: a column, so the rail keeps its own width. */}
      <div className="flex min-h-0 shrink-0 flex-col">
        <AppRail listVisible />
      </div>
      <div className="min-w-0 flex-1 overflow-hidden">{children}</div>
    </div>
  )
}

/** Activity open: its rail button is current, and the inbox fills the list column under its own header. */
export const inbox = defineFixture({
  width: 340,
  setup: railSetup({ body: 'agents', activity: true }),
  render: () => (
    <RailFrame height={860}>
      <ActivityHeader />
      <InboxPreview />
    </RailFrame>
  )
})

export const inboxMessages = defineFixture({
  width: 340,
  setup: railSetup({ body: 'agents', activity: true }),
  render: () => (
    <RailFrame height={560}>
      <ActivityHeader />
      <InboxPreview view="messages" />
    </RailFrame>
  )
})

/** First visit: Orca's own message sits above what agents wrote. */
export const inboxGuide = defineFixture({
  width: 340,
  setup: railSetup({ body: 'agents', activity: true }),
  render: () => (
    <RailFrame height={860}>
      <ActivityHeader />
      <InboxPreview view="messages" guide />
    </RailFrame>
  )
})

/** A paired server could not be read: it says so above what the other computers hold. */
export const inboxMessagesReadFailed = defineFixture({
  width: 340,
  setup: railSetup({ body: 'agents', activity: true }),
  render: () => (
    <RailFrame height={560}>
      <ActivityHeader />
      <InboxPreview view="messages" failedHosts={[STUDIO_HOST]} />
    </RailFrame>
  )
})

/** Three rows picked, one an agent message: the toolbar turns into the bulk bar and every pickable row shows its checkbox. */
export const inboxPicking = defineFixture({
  width: 340,
  setup: railSetup({ body: 'agents', activity: true }),
  render: () => (
    <RailFrame height={860}>
      <ActivityHeader />
      <InboxPreview
        picked={[
          'item-2',
          ...['agent', 'message'].map(
            (kind) => INBOX_ENTRIES.find((e) => e.kind === kind)?.key ?? ''
          )
        ]}
      />
    </RailFrame>
  )
})

/** Unreads on: read outcomes are hidden; to-dos and every bot item still in Needs you stay. */
export const inboxUnreads = defineFixture({
  width: 340,
  setup: railSetup({ body: 'agents', activity: true }),
  render: () => (
    <RailFrame height={720}>
      <ActivityHeader />
      <InboxPreview unreadsOnly />
    </RailFrame>
  )
})

/** Activity closed: Workspaces is current, the bell carries the unread dot, and Projects has no bell. */
export const closed = defineFixture({
  width: 340,
  setup: railSetup({ body: 'workspaces', activity: true }),
  render: () => (
    <RailFrame height={360}>
      <BotsHeader />
      <ProjectsHeader />
    </RailFrame>
  )
})

/** Nothing new: the bell has no dot. */
export const quiet = defineFixture({
  width: 340,
  setup: railSetup({ body: 'workspaces', activity: false }),
  render: () => (
    <RailFrame height={360}>
      <BotsHeader />
      <ProjectsHeader />
    </RailFrame>
  )
})

/** Today, and still with the rail off: the bell sits in the Projects header and carries a dot while agents work. */
export const bellToday = defineFixture({
  width: 300,
  render: () => (
    <SidebarFrame>
      <ProjectsHeader todayBadge={<TodayBadge counts={{ attention: 0, working: 40 }} />} />
    </SidebarFrame>
  )
})

/** Today, with agents waiting on you. */
export const bellNeedsYou = defineFixture({
  width: 300,
  render: () => (
    <SidebarFrame>
      <ProjectsHeader todayBadge={<TodayBadge counts={{ attention: 12, working: 3 }} />} />
    </SidebarFrame>
  )
})

/** Today, with nothing working or waiting. */
export const bellIdle = defineFixture({
  width: 300,
  render: () => (
    <SidebarFrame>
      <ProjectsHeader todayBadge={<TodayBadge counts={{ attention: 0, working: 0 }} />} />
    </SidebarFrame>
  )
})

/** Nothing needs you and everything is read. */
export const inboxEmpty = defineFixture({
  width: 340,
  setup: railSetup({ body: 'agents', activity: false }),
  render: () => (
    <RailFrame height={420}>
      <ActivityHeader />
      <ActivityInboxEmpty />
    </RailFrame>
  )
})
