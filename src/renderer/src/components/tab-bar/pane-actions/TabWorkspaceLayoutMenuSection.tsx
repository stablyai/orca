import {
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuItem,
  ContextMenuShortcut
} from '@/components/ui/context-menu'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Columns2, MoveRight } from 'lucide-react'
import type { TabSplitDirection } from '../../../store/slices/tabs/tabs-slice-contract'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { canMoveTabToNewPaneColumn, moveTabToNewPaneColumn } from './tab-move-to-pane-column'
import { TabWindowMenuItems } from './TabWindowMenuItems'
import { findWorktreeOfGroup, useTabWindowMenuModel } from './tab-window-menu-model'
import { canMoveTabToAnotherWorkspace } from '@/lib/workspace/tab-moves/tab-move-targets'
import { useAppStore } from '@/store'
import { TabWorkspaceSubmenu } from './TabWorkspaceSubmenu'

const PANE_COLUMN_DIRECTIONS: TabSplitDirection[] = ['right', 'left', 'down', 'up']

function paneColumnDirectionIcon(direction: TabSplitDirection): React.JSX.Element {
  switch (direction) {
    case 'right':
      return <ArrowRight className="size-3.5 shrink-0" />
    case 'left':
      return <ArrowLeft className="size-3.5 shrink-0" />
    case 'down':
      return <ArrowDown className="size-3.5 shrink-0" />
    case 'up':
      return <ArrowUp className="size-3.5 shrink-0" />
  }
}

function paneColumnDirectionLabel(direction: TabSplitDirection, t: Translate = translate): string {
  switch (direction) {
    case 'right':
      return t('auto.components.tab.bar.TabWorkspaceLayoutMenuSection.right', 'Right')
    case 'left':
      return t('auto.components.tab.bar.TabWorkspaceLayoutMenuSection.left', 'Left')
    case 'down':
      return t('auto.components.tab.bar.TabWorkspaceLayoutMenuSection.down', 'Down')
    case 'up':
      return t('auto.components.tab.bar.TabWorkspaceLayoutMenuSection.up', 'Up')
  }
}

/** The tab's workspace when another can take it. Read once per menu open, as the window items are. */
function workspaceTabMayLeave(tabId: string, groupId: string): string | null {
  const worktreeId = findWorktreeOfGroup(useAppStore.getState().groupsByWorktree, groupId)
  return worktreeId && canMoveTabToAnotherWorkspace(worktreeId, tabId) ? worktreeId : null
}

export function TabWorkspaceLayoutMenuSection({
  unifiedTabId,
  groupId,
  leadingSeparator = false,
  trailingSeparator = false,
  shortcutLabels
}: {
  unifiedTabId: string
  groupId: string
  leadingSeparator?: boolean
  trailingSeparator?: boolean
  shortcutLabels?: Partial<Record<TabSplitDirection, string>>
}): React.JSX.Element | null {
  const t = useTranslate()
  const canMoveToSplit = canMoveTabToNewPaneColumn(unifiedTabId, groupId)
  const windowModel = useTabWindowMenuModel({
    tabId: unifiedTabId,
    groupId,
    scope: 'tab'
  })
  const hasWindowItems =
    windowModel !== null && (windowModel.canMoveToNewWindow || windowModel.destinations.length > 0)
  const worktreeId = workspaceTabMayLeave(unifiedTabId, groupId)
  if (!canMoveToSplit && !hasWindowItems && !worktreeId) {
    return null
  }

  return (
    <>
      {leadingSeparator ? <ContextMenuSeparator /> : null}
      <ContextMenuSub>
        <ContextMenuSubTrigger className="[&>svg:last-child]:size-3.5">
          <MoveRight className="size-3.5 shrink-0" />
          {t('tabMove.moveTo', 'Move to…')}
        </ContextMenuSubTrigger>
        <ContextMenuSubContent
          animation="none"
          className="max-w-[calc(100vw-1rem)] whitespace-nowrap"
        >
          {canMoveToSplit ? (
            <ContextMenuSub>
              <ContextMenuSubTrigger className="[&>svg:last-child]:size-3.5">
                <Columns2 className="size-3.5 shrink-0" />
                {t(
                  'auto.components.tab.bar.TabWorkspaceLayoutMenuSection.moveToPaneColumn',
                  'Move to Split'
                )}
              </ContextMenuSubTrigger>
              <ContextMenuSubContent
                animation="none"
                className="max-w-[calc(100vw-1rem)] whitespace-nowrap"
              >
                {PANE_COLUMN_DIRECTIONS.map((direction) => (
                  <ContextMenuItem
                    key={direction}
                    onSelect={() => {
                      moveTabToNewPaneColumn({ unifiedTabId, groupId, direction })
                    }}
                  >
                    {paneColumnDirectionIcon(direction)}
                    {paneColumnDirectionLabel(direction, t)}
                    {shortcutLabels?.[direction] ? (
                      <ContextMenuShortcut>{shortcutLabels[direction]}</ContextMenuShortcut>
                    ) : null}
                  </ContextMenuItem>
                ))}
              </ContextMenuSubContent>
            </ContextMenuSub>
          ) : null}
          {windowModel ? <TabWindowMenuItems model={windowModel} menuKind="context" /> : null}
          {worktreeId ? <TabWorkspaceSubmenu worktreeId={worktreeId} tabId={unifiedTabId} /> : null}
        </ContextMenuSubContent>
      </ContextMenuSub>
      {trailingSeparator ? <ContextMenuSeparator /> : null}
    </>
  )
}
