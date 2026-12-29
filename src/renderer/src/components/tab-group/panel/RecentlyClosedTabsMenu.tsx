import { Globe2, History, TerminalSquare } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { getBrowserTabLabel } from '@/components/tab-bar/browser-tabs/browser-tab-label'
import { EditorFileTabIcon } from '@/components/tab-bar/strip/TabLeadingIcon'
import { reopenPickedClosedTab } from '@/components/terminal/tab-lifecycle/reopen-closed-workspace-tab'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { getEditorDisplayLabel } from '@/store/slices/editor/presentation/editor-labels'
import type { RecentlyClosedTab } from '@/store/slices/tabs/recently-closed-tab-list'
import { agentTypeToIconAgent } from '#shared/agent-status/presentation/agent-type-icon-agent'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'

function openSessionHistory(): void {
  appStoreActions.setRightSidebarTab('vault')
  appStoreActions.setRightSidebarOpen(true)
}

function closedTabKey(tab: RecentlyClosedTab): string {
  switch (tab.kind) {
    case 'chat':
      return `${tab.closed.executionHostId}:${tab.closed.sessionId}`
    case 'terminal':
      return tab.closed.sourceTabId
    case 'browser':
      return tab.closed.workspace.id
    case 'editor':
      return tab.closed.reopenId ?? tab.closed.filePath
  }
}

function closedTabLabel(
  tab: RecentlyClosedTab,
  t: Translate,
  fileLabel: 'fileName' | 'relativePath' = 'fileName'
): string {
  switch (tab.kind) {
    case 'chat':
    case 'terminal':
      return tab.closed.title
    case 'browser':
      return getBrowserTabLabel(tab.closed.workspace, t)
    case 'editor':
      return getEditorDisplayLabel(
        { ...tab.closed, id: tab.closed.reopenId ?? '', isDirty: false },
        fileLabel,
        t
      )
  }
}

function ClosedTabIcon({ tab }: { tab: RecentlyClosedTab }): React.JSX.Element {
  switch (tab.kind) {
    case 'chat':
      return <AgentIcon agent={agentTypeToIconAgent(tab.closed.agent)} size={14} />
    case 'terminal':
      return <TerminalSquare className="size-3.5" />
    case 'browser':
      return <Globe2 className="size-3.5" />
    case 'editor':
      return <EditorFileTabIcon file={tab.closed} className="size-3.5 shrink-0" />
  }
}

export function RecentlyClosedTabsMenu({
  worktreeId,
  tabs
}: {
  worktreeId: string
  tabs: readonly RecentlyClosedTab[]
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  // Session History follows the main window's workspace, not the floating one.
  const sessionHistory =
    worktreeId === FLOATING_TERMINAL_WORKTREE_ID ? null : (
      <DropdownMenuItem onSelect={openSessionHistory}>
        <History className="size-4" />
        {t('recentlyClosedTabs.sessionHistory', 'Session History…')}
      </DropdownMenuItem>
    )
  if (tabs.length === 0) {
    return sessionHistory
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <History className="size-4" />
        {t('recentlyClosedTabs.title', 'Recently Closed')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent scrollable className="w-72 max-w-[calc(100vw-1rem)]">
        {tabs.map((tab) => (
          <DropdownMenuItem
            key={closedTabKey(tab)}
            onSelect={() => reopenPickedClosedTab(worktreeId, tab)}
          >
            <ClosedTabIcon tab={tab} />
            <span
              className="min-w-0 flex-1 truncate"
              title={closedTabLabel(tab, t, 'relativePath')}
            >
              {closedTabLabel(tab, t)}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {formatUiShortTimeAgo(tab.closed.closedAt, intlLocale)}
            </span>
          </DropdownMenuItem>
        ))}
        {sessionHistory ? <DropdownMenuSeparator /> : null}
        {sessionHistory}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
