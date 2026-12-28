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
import { OptionChoiceSubmenu } from '../../worktree-list/controls/OptionChoiceSubmenu'
import {
  CARD_LAYOUT_OPTIONS,
  GROUP_BY_OPTIONS
} from '../../worktree-list/controls/sidebar-workspace-option-items'
import { RowDisplayItems } from '../ThreadDisplayMenu'

function saveView(patch: Partial<UnifiedSidebarView>): void {
  const saved = useAppStore.getState().settings?.unifiedSidebarView
  void appStoreActions.updateSettings({ unifiedSidebarView: { ...saved, ...patch } })
}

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

type ArrangementProps = { view: UnifiedSidebarView; preserveWorkspaceBoardOpen: boolean }

function ShowSubmenu({ view, preserveWorkspaceBoardOpen }: ArrangementProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <OptionChoiceSubmenu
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

function GroupBySubmenu({ view, preserveWorkspaceBoardOpen }: ArrangementProps): React.JSX.Element {
  const t = useTranslate()
  const groupBy = useAppStoreKey('groupBy')
  return (
    <OptionChoiceSubmenu
      label={t('auto.components.sidebar.SidebarWorkspaceOptionsMenu.dc0bb670bc', 'Group by')}
      choices={GROUP_BY_OPTIONS}
      value={view.workspaces ? groupBy : view.threadGroupBy}
      onChange={(id) =>
        view.workspaces ? appStoreActions.setGroupBy(id) : saveView({ threadGroupBy: id })
      }
      preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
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
          <GroupBySubmenu view={view} preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen} />
        </>
      ) : null}
      {children}
      {section === 'arrange' && !view.workspaces ? <ThreadRowDisplaySubmenu view={view} /> : null}
    </>
  )
}
