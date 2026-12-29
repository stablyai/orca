import type { ReactNode } from 'react'
import { Eye, Layers, LayoutList } from 'lucide-react'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { unifiedSidebarView, type UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import type { WorkspaceViewSection } from '#shared/workspace-view/workspace-view-options'
import { OptionChoiceSubmenu } from '../../worktree-list/controls/OptionChoiceSubmenu'
import { GROUP_BY_OPTIONS } from '../../worktree-list/controls/sidebar-workspace-option-items'
import { RowDisplayItems } from '../ThreadDisplayMenu'

let pendingView = Promise.resolve()

function saveView(patch: Partial<UnifiedSidebarView>): void {
  pendingView = pendingView
    .then(async () => {
      const saved = useAppStore.getState().settings?.unifiedSidebarView
      await appStoreActions.updateSettings({ unifiedSidebarView: { ...saved, ...patch } })
    })
    .catch((error) => {
      console.error(error)
    })
}

function ViewCheckbox({
  option,
  view,
  children
}: {
  option: 'reviews' | 'plainTerminals' | 'closedThreads'
  view: UnifiedSidebarView
  children: ReactNode
}): React.JSX.Element {
  return (
    <DropdownMenuCheckboxItem
      checked={view[option]}
      onSelect={(event) => event.preventDefault()}
      onCheckedChange={(checked) => saveView({ [option]: checked === true })}
    >
      {children}
    </DropdownMenuCheckboxItem>
  )
}

/** The workspace cards' choice, in today's menu of what a card shows; nothing while the Unified sidebar is off. */
export function PlainTerminalsProperty(): React.JSX.Element | null {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const view = isSecondaryAppWindow() ? null : unifiedSidebarView(settings)
  return view ? (
    <ViewCheckbox option="plainTerminals" view={view}>
      {t('sidebar.unified.plainTerminals', 'Plain terminals')}
    </ViewCheckbox>
  ) : null
}

/** Opt-in closed-thread rows under the active workspace card; nothing while the Unified sidebar is off. */
export function ClosedThreadsProperty(): React.JSX.Element | null {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const view = isSecondaryAppWindow() ? null : unifiedSidebarView(settings)
  return view ? (
    <ViewCheckbox option="closedThreads" view={view}>
      {t('sidebar.unified.closedThreads', 'Closed threads')}
    </ViewCheckbox>
  ) : null
}

/** What a thread's row shows; every thread is drawn the same way. */
function ThreadDisplaySubmenu({ view }: { view: UnifiedSidebarView }): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Eye />
        {t('threads.display', 'Thread display')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <RowDisplayItems display={view} onChange={saveView} />
        <ViewCheckbox option="reviews" view={view}>
          {t('sidebar.cardDisplay.pr', 'PR/MR')}
        </ViewCheckbox>
        <ViewCheckbox option="plainTerminals" view={view}>
          {t('sidebar.unified.plainTerminals', 'Plain terminals')}
        </ViewCheckbox>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

type ArrangementProps = { view: UnifiedSidebarView; preserveWorkspaceBoardOpen: boolean }

function ShowSubmenu({ view, preserveWorkspaceBoardOpen }: ArrangementProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <OptionChoiceSubmenu
      icon={<LayoutList />}
      label={t('sidebar.unified.show', 'Show')}
      choices={[
        { id: 'threads', label: t('sidebar.unified.showThreads', 'Threads'), description: null },
        {
          id: 'workspaces',
          label: t('sidebar.unified.showWorkspaces', 'Workspaces'),
          description: null
        }
      ]}
      value={view.workspaces ? 'workspaces' : 'threads'}
      onChange={(list) => saveView({ workspaces: list === 'workspaces' })}
      preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
    />
  )
}

function GroupByControl({ view, preserveWorkspaceBoardOpen }: ArrangementProps): React.JSX.Element {
  const t = useTranslate()
  const groupBy = useAppStoreKey('groupBy')
  if (view.workspaces) {
    return (
      <OptionChoiceSubmenu
        icon={<Layers />}
        label={t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.dc0bb670bc', 'Group by')}
        preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
        choices={GROUP_BY_OPTIONS}
        value={groupBy}
        onChange={appStoreActions.setGroupBy}
      />
    )
  }
  const choices = GROUP_BY_OPTIONS.map(({ id, label, description }) =>
    id === 'workspace-status'
      ? {
          id: 'agent-status' as const,
          label: t('sidebar.unified.agentStatus', 'Agent status'),
          description: null
        }
      : { id, label, description }
  )
  return (
    <OptionChoiceSubmenu
      icon={<Layers />}
      label={t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.dc0bb670bc', 'Group by')}
      preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
      choices={choices}
      value={view.threadGroupBy}
      onChange={(threadGroupBy) => saveView({ threadGroupBy })}
    />
  )
}

/** One section of the view options; `children` are today's own rows for what both sidebars share. */
export function UnifiedSidebarOptionItems({
  section,
  view,
  preserveWorkspaceBoardOpen,
  children
}: ArrangementProps & {
  section: WorkspaceViewSection
  children: ReactNode
}): React.JSX.Element {
  return (
    <>
      {section === 'arrange' ? (
        <>
          <ShowSubmenu view={view} preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen} />
          <GroupByControl view={view} preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen} />
        </>
      ) : null}
      {children}
      {section === 'arrange' && !view.workspaces ? <ThreadDisplaySubmenu view={view} /> : null}
    </>
  )
}
