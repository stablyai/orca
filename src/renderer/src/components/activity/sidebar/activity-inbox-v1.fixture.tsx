// Design preview for docs/activity-center-design.md (Activity inbox v1), drawn with the real app rail
// (including its Activity button and dot), sidebar section headers and the inbox's own flat list of rows
// and its empty state. v1 is for the experimental app rail only.
import { DndContext } from '@dnd-kit/core'
import { Bell, CheckCheck, FolderPlus, Plus, SlidersHorizontal } from 'lucide-react'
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
import { ActivityInboxEmpty } from '../inbox/ActivityInboxEmpty'
import { ActivityInboxEntryRow } from '../inbox/activity-inbox-entries'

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
              <SlidersHorizontal className="size-3.5" />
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

/** The inbox as ActivityInbox draws it: one flat list, newest first. */
function InboxPreview() {
  return (
    <ul className="px-1.5 pb-2">
      {INBOX_ENTRIES.map((entry) => (
        <ActivityInboxEntryRow
          key={entry.key}
          entry={entry}
          // The bot item you opened last, drawn as the selected row.
          selected={entry.key === 'item-1'}
          onOpened={noop}
          onOpenThread={noop}
        />
      ))}
    </ul>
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
