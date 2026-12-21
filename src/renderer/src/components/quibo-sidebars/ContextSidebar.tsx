import { useState } from 'react'
import type React from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { AppStatusDots } from './AppStatusDots'
import { OrgSwitcher, type OrgSwitcherProps } from './OrgSwitcher'
import {
  AUTOMATION_GROUPS,
  CONTEXT_SIDEBAR_WIDTH,
  FACTORY_GROUPS,
  MORE_ENTRIES,
  TASK_SOURCES,
  type ConnectedAppStatuses,
  type ContextSidebarKind,
  type MoreEntryId,
  type SidebarEntry,
  type SidebarGroup
} from './context-sidebar-model'

function GroupTitle({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="px-3 pt-3 pb-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
      {children}
    </div>
  )
}

function Row({
  entry,
  current,
  onSelect
}: {
  entry: SidebarEntry
  current: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      data-current={current ? 'true' : undefined}
      aria-current={current ? 'true' : undefined}
      onClick={onSelect}
      className={cn(
        'flex h-7 w-full items-center justify-between rounded-md px-2 text-left text-[13px] text-foreground',
        'hover:bg-accent data-[current=true]:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'
      )}
    >
      <span className="truncate">{entry.label}</span>
      {entry.count !== undefined ? (
        <span className="text-2xs text-muted-foreground">{entry.count}</span>
      ) : null}
    </button>
  )
}

function Groups({ groups }: { groups: SidebarGroup[] }): React.JSX.Element {
  const [current, setCurrent] = useState<string>(groups[0]?.entries[0]?.id ?? '')
  return (
    <>
      {groups.map((group) => (
        <div key={group.id} className="px-1">
          <GroupTitle>{group.title}</GroupTitle>
          {group.entries.length === 0 ? (
            <div className="px-2 py-1 text-xs text-muted-foreground">None yet</div>
          ) : (
            group.entries.map((entry) => (
              <Row
                key={entry.id}
                entry={entry}
                current={current === entry.id}
                onSelect={() => setCurrent(entry.id)}
              />
            ))
          )}
        </div>
      ))}
    </>
  )
}

function TaskSources(): React.JSX.Element {
  const [current, setCurrent] = useState('notion')
  return (
    <div className="px-1">
      <GroupTitle>Sources</GroupTitle>
      {TASK_SOURCES.map((entry) => (
        <Row
          key={entry.id}
          entry={entry}
          current={current === entry.id}
          onSelect={() => setCurrent(entry.id)}
        />
      ))}
    </div>
  )
}

function PagesList(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="px-1">
      <GroupTitle>{t('auto.components.quibo-sidebars.ContextSidebar.pages', 'Pages')}</GroupTitle>
      <Row
        entry={{
          id: 'library',
          label: t('auto.components.quibo-sidebars.ContextSidebar.library', 'Library')
        }}
        current={false}
        onSelect={appStoreActions.openLibraryPage}
      />
    </div>
  )
}

function openMoreEntry(id: MoreEntryId): void {
  const actions = {
    artifacts: appStoreActions.openArtifactsPage,
    skills: appStoreActions.openSkillsPage,
    library: appStoreActions.openLibraryPage,
    plugins: appStoreActions.openPluginsPage,
    mobile: appStoreActions.openMobilePage
  }
  actions[id]()
}

function MoreList({ activeId }: { activeId?: MoreEntryId }): React.JSX.Element {
  return (
    <div className="px-1">
      <GroupTitle>More</GroupTitle>
      {MORE_ENTRIES.map((entry) => (
        <Row
          key={entry.id}
          entry={entry}
          current={activeId === entry.id}
          onSelect={() => openMoreEntry(entry.id)}
        />
      ))}
    </div>
  )
}

const TITLES: Record<ContextSidebarKind, string> = {
  factory: 'Factory',
  tasks: 'External tasks',
  automations: 'Automations',
  more: 'More'
}

export function ContextSidebar({
  kind,
  activeMoreId,
  statuses,
  organisations
}: {
  kind: ContextSidebarKind
  activeMoreId?: MoreEntryId
  statuses?: ConnectedAppStatuses
  organisations?: OrgSwitcherProps
}): React.JSX.Element {
  return (
    <nav
      aria-label={TITLES[kind]}
      data-slot="context-sidebar"
      data-context-sidebar={kind}
      style={{ width: CONTEXT_SIDEBAR_WIDTH }}
      className="flex h-full min-h-0 shrink-0 flex-col bg-worktree-sidebar text-worktree-sidebar-foreground"
    >
      {organisations ? (
        <div className="shrink-0 border-b border-border px-1 py-1">
          <OrgSwitcher {...organisations} />
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto worktree-sidebar-scrollbar">
        {kind === 'factory' ? (
          <>
            <PagesList />
            <Groups groups={FACTORY_GROUPS} />
          </>
        ) : null}
        {kind === 'tasks' ? <TaskSources /> : null}
        {kind === 'automations' ? <Groups groups={AUTOMATION_GROUPS} /> : null}
        {kind === 'more' ? <MoreList activeId={activeMoreId} /> : null}
      </div>
      <AppStatusDots statuses={statuses} />
    </nav>
  )
}
