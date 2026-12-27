import type { ReactNode } from 'react'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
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
import { OptionChoiceList } from '../../worktree-list/controls/OptionChoiceList'
import {
  CARD_LAYOUT_OPTIONS,
  GROUP_BY_OPTIONS,
  SORT_OPTIONS
} from '../../worktree-list/controls/sidebar-workspace-option-items'
import { RowDisplayItems } from '../ThreadDisplayMenu'

function saveView(patch: Partial<UnifiedSidebarView>): void {
  const saved = useAppStore.getState().settings?.unifiedSidebarView
  void appStoreActions.updateSettings({ unifiedSidebarView: { ...saved, ...patch } })
}

const isThreadSortBy = (id: string): id is UnifiedSidebarView['threadSortBy'] =>
  id === 'smart' || id === 'recent' || id === 'name'

function ViewCheckbox({
  option,
  view,
  children
}: {
  option: 'reviews' | 'plainTerminals'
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

/** How a thread's row looks and what it shows. */
function ThreadRowDisplaySubmenu({ view }: { view: UnifiedSidebarView }): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {t('sidebar.unified.rowDisplay', 'Row display')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup
          value={view.threadRows}
          onValueChange={(id) => {
            const layout = CARD_LAYOUT_OPTIONS.find((option) => option.id === id)
            if (layout) {
              saveView({ threadRows: layout.id })
            }
          }}
        >
          {CARD_LAYOUT_OPTIONS.map((option) => (
            <DropdownMenuRadioItem
              key={option.id}
              value={option.id}
              onSelect={(event) => event.preventDefault()}
            >
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <ViewCheckbox option="reviews" view={view}>
          {t('sidebar.cardDisplay.pr', 'PR/MR')}
        </ViewCheckbox>
        <ViewCheckbox option="plainTerminals" view={view}>
          {t('sidebar.unified.plainTerminals', 'Plain terminals')}
        </ViewCheckbox>
        <RowDisplayItems
          display={{
            ...view,
            // Offer only what the rows as arranged can show.
            workspaceName: view.threadRows === 'detailed' ? view.workspaceName : undefined,
            projectName: view.threadRows === 'detailed' ? view.projectName : undefined
          }}
          onChange={saveView}
        />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

// What both lists offer comes first, so switching between them moves no row above the last ones.
const GROUP_BY_CHOICES = (['none', 'repo', 'workspace-status', 'pr-status'] as const).flatMap(
  (id) => GROUP_BY_OPTIONS.filter((option) => option.id === id)
)
const THREAD_SORT_CHOICES = (['smart', 'recent', 'name'] as const).flatMap((id) =>
  SORT_OPTIONS.filter((option) => option.id === id)
)
const WORKSPACE_SORT_CHOICES = [
  ...THREAD_SORT_CHOICES,
  ...SORT_OPTIONS.filter((option) => !isThreadSortBy(option.id))
]

function ListArrangementItems({ view }: { view: UnifiedSidebarView }): React.JSX.Element {
  const t = useTranslate()
  const groupBy = useAppStoreKey('groupBy')
  const sortBy = useAppStoreKey('sortBy')
  return (
    <>
      <OptionChoiceList
        label={t('sidebar.unified.list', 'List')}
        choices={[
          { id: 'threads', label: t('sidebar.unified.listThreads', 'Threads') },
          { id: 'workspaces', label: t('sidebar.unified.listWorkspaces', 'Workspaces') }
        ]}
        value={view.workspaces ? 'workspaces' : 'threads'}
        onChange={(list) => saveView({ workspaces: list === 'workspaces' })}
      />
      <DropdownMenuSeparator />
      <OptionChoiceList
        label={t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.dc0bb670bc', 'Group by')}
        choices={GROUP_BY_CHOICES}
        value={view.workspaces ? groupBy : view.threadGroupBy}
        onChange={(id) =>
          view.workspaces ? appStoreActions.setGroupBy(id) : saveView({ threadGroupBy: id })
        }
      />
      <DropdownMenuSeparator />
      <OptionChoiceList
        label={t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.7bada3b1ab', 'Sort by')}
        choices={view.workspaces ? WORKSPACE_SORT_CHOICES : THREAD_SORT_CHOICES}
        value={view.workspaces ? sortBy : view.threadSortBy}
        onChange={(id) => {
          if (view.workspaces) {
            appStoreActions.setSortBy(id)
          } else if (isThreadSortBy(id)) {
            saveView({ threadSortBy: id })
          }
        }}
      />
    </>
  )
}

/** One section of the view options; `children` are today's own rows for what both sidebars share. */
export function UnifiedSidebarOptionItems({
  section,
  view,
  children
}: {
  section: WorkspaceViewSection
  view: UnifiedSidebarView
  children: ReactNode
}): React.JSX.Element {
  return (
    <>
      {section === 'group' ? <ListArrangementItems view={view} /> : null}
      {children}
      {section === 'arrange' && !view.workspaces ? <ThreadRowDisplaySubmenu view={view} /> : null}
    </>
  )
}
