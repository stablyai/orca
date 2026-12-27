import type { ReactNode } from 'react'
import { Layers } from 'lucide-react'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  unifiedSidebarView,
  type UnifiedSidebarView
} from '../../../../../../shared/settings/unified-sidebar-view'
import type { WorkspaceViewSection } from '../../../../../../shared/workspace-view/workspace-view-options'
import { FilterToggleRow } from '../../worktree-list/controls/FilterToggleRow'
import { OptionChoiceSubmenu } from '../../worktree-list/controls/OptionChoiceSubmenu'
import {
  CARD_LAYOUT_OPTIONS,
  GROUP_BY_OPTIONS,
  SORT_OPTIONS
} from '../../worktree-list/controls/sidebar-workspace-option-items'
import { SidebarGroupByToggle } from '../../worktree-list/controls/SidebarGroupByToggle'
import { RowDisplayItems } from '../ThreadDisplayMenu'

function saveView(patch: Partial<UnifiedSidebarView>): void {
  const saved = useAppStore.getState().settings?.unifiedSidebarView
  void appStoreActions.updateSettings({ unifiedSidebarView: { ...saved, ...patch } })
}

const isThreadGroupBy = (id: string): id is UnifiedSidebarView['threadGroupBy'] =>
  id === 'repo' || id === 'none'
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

/** What the thread list shows, on each row and between them. */
function ThreadListShowSubmenu({ view }: { view: UnifiedSidebarView }): React.JSX.Element {
  const t = useTranslate()
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>{t('sidebar.unified.show', 'Show')}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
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

/** One section of the view options. `children` are today's own rows for it, all of them the cards'
 *  except the project order; the thread list keeps its own choices around them. */
export function UnifiedSidebarOptionItems({
  section,
  view,
  children
}: {
  section: WorkspaceViewSection
  view: UnifiedSidebarView
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  if (section === 'group') {
    return (
      <>
        {children}
        {view.workspaces ? null : (
          <div className="px-2 pt-0.5 pb-1">
            <SidebarGroupByToggle
              groupBy={view.threadGroupBy}
              setGroupBy={(groupBy) => {
                if (isThreadGroupBy(groupBy) && groupBy !== view.threadGroupBy) {
                  saveView({ threadGroupBy: groupBy })
                }
              }}
              options={GROUP_BY_OPTIONS.filter((option) => isThreadGroupBy(option.id))}
            />
          </div>
        )}
        <DropdownMenuLabel>{t('sidebar.unified.thenBy', 'Then by')}</DropdownMenuLabel>
        <FilterToggleRow
          icon={<Layers className="size-3.5" />}
          label={t('sidebar.unified.workspace', 'Workspace')}
          checked={view.workspaces}
          onChange={(workspaces) => saveView({ workspaces })}
        />
      </>
    )
  }
  if (section !== 'arrange' || view.workspaces) {
    return <>{children}</>
  }
  return (
    <>
      <OptionChoiceSubmenu
        label={t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.7bada3b1ab', 'Sort by')}
        choices={SORT_OPTIONS.filter((option) => isThreadSortBy(option.id))}
        value={view.threadSortBy}
        onChange={(id) => {
          if (isThreadSortBy(id)) {
            saveView({ threadSortBy: id })
          }
        }}
      />
      {children}
      <OptionChoiceSubmenu
        label={t('sidebar.unified.rows', 'Rows')}
        choices={CARD_LAYOUT_OPTIONS}
        value={view.threadRows}
        onChange={(threadRows) => saveView({ threadRows })}
      />
      <ThreadListShowSubmenu view={view} />
    </>
  )
}
