import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'

export type ContextSidebarKind = 'factory' | 'tasks' | 'automations' | 'more'

export const CONTEXT_SIDEBAR_WIDTH = 220

const KIND_BY_VIEW: Partial<Record<TopLevelView, ContextSidebarKind>> = {
  factory: 'factory',
  tasks: 'tasks',
  automations: 'automations',
  artifacts: 'more',
  skills: 'more',
  plugins: 'more',
  mobile: 'more',
  library: 'more'
}

export function contextSidebarKindForView(view: TopLevelView): ContextSidebarKind | null {
  return KIND_BY_VIEW[view] ?? null
}

export type ConnectedAppId = 'notion' | 'github' | 'slack'
export type ConnectedAppStatus = 'connected' | 'attention' | 'disconnected'
export type ConnectedAppStatuses = Partial<Record<ConnectedAppId, ConnectedAppStatus>>

export const CONNECTED_APPS: { id: ConnectedAppId; label: string }[] = [
  { id: 'notion', label: 'Notion' },
  { id: 'github', label: 'GitHub' },
  { id: 'slack', label: 'Slack' }
]

export type SidebarEntry = { id: string; label: string; count?: number }
export type SidebarGroup = { id: string; title: string; entries: SidebarEntry[] }

export const FACTORY_GROUPS: SidebarGroup[] = [
  {
    id: 'views',
    title: 'Saved views',
    entries: [
      { id: 'needs-you', label: 'Needs you' },
      { id: 'in-flight', label: 'In flight' },
      { id: 'shipped', label: 'Shipped this week' }
    ]
  },
  {
    id: 'sources',
    title: 'Source',
    entries: [
      { id: 'all-sources', label: 'All sources' },
      { id: 'notion', label: 'Notion' },
      { id: 'github', label: 'GitHub' },
      { id: 'jira', label: 'Jira' },
      { id: 'linear', label: 'Linear' }
    ]
  },
  {
    id: 'repos',
    title: 'Repo',
    entries: [{ id: 'all-repos', label: 'All repos' }]
  },
  {
    id: 'workflows',
    title: 'Workflows',
    entries: [
      { id: 'triage', label: 'Triage' },
      { id: 'build-review', label: 'Build and review' }
    ]
  }
]

export const TASK_SOURCES: SidebarEntry[] = [
  { id: 'notion', label: 'Notion' },
  { id: 'github', label: 'GitHub' },
  { id: 'jira', label: 'Jira' },
  { id: 'linear', label: 'Linear' }
]

export const AUTOMATION_GROUPS: SidebarGroup[] = [
  { id: 'schedule', title: 'Schedule', entries: [] },
  { id: 'event', title: 'Event', entries: [] },
  { id: 'webhook', title: 'Webhook', entries: [] }
]

export type MoreEntryId = 'artifacts' | 'skills' | 'library' | 'plugins' | 'mobile'
export const MORE_ENTRIES: { id: MoreEntryId; label: string }[] = [
  { id: 'artifacts', label: 'Artifacts' },
  { id: 'skills', label: 'Skills' },
  { id: 'library', label: 'Library' },
  { id: 'plugins', label: 'Plugins' },
  { id: 'mobile', label: 'Mobile' }
]

export function moreEntryIdForView(view: TopLevelView): MoreEntryId | undefined {
  return MORE_ENTRIES.find((entry) => entry.id === view)?.id
}
