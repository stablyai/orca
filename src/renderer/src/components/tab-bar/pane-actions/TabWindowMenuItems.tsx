import { AppWindow, SquareArrowOutUpRight } from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import { runTabGroupMove } from '@/lib/workspace/ownership/pending-tab-group-moves'
import type { ClaimResult } from '../../../../../shared/window-ownership/window-ownership-contracts'
import type { TabWindowDestination } from '@/lib/workspace/ownership/tab-window-moves'
import {
  moveGroupToNewWindow,
  moveGroupToWindow,
  moveTabToNewWindow,
  moveTabsToWindow
} from '@/lib/workspace/ownership/tab-window-moves'
import { canMoveTabGroup, type TabWindowMenuModel } from './tab-window-menu-model'

const SUB_CONTENT_CLASS = 'max-w-[calc(100vw-1rem)] whitespace-nowrap'

function claimFailureMessage(result: ClaimResult, t: Translate): string | null {
  if (result.ok || result.code === 'commit_failed') {
    // commit_failed already raised ownership:moveFailed and its toast.
    return null
  }
  switch (result.code) {
    case 'busy':
      return t('tabWindow.busy', 'This workspace is already moving between windows.')
    case 'item_not_found':
      return t('tabWindow.notFound', 'This tab is no longer open.')
    case 'host_outdated':
      return t(
        'tabWindow.hostOutdated',
        'Update Orca on this workspace’s server to move its tabs between windows.'
      )
    case 'group_unsupported':
    case 'workspace_archived':
    case 'folder_project_unsupported':
    case 'invalid_target':
    case 'target_failed':
      return t('tabWindow.failed', 'Could not move to that window.')
  }
}

function runMove(move: () => Promise<ClaimResult>, t: Translate): void {
  void move()
    .then((result) => {
      const message = claimFailureMessage(result, t)
      if (message) {
        toast.error(message)
      }
    })
    .catch(() => {
      toast.error(t('tabWindow.failed', 'Could not move to that window.'))
    })
}

async function moveToDestination(
  model: TabWindowMenuModel,
  destination?: TabWindowDestination
): Promise<ClaimResult> {
  if (model.scope === 'tab') {
    return destination
      ? moveTabsToWindow(model.workspace, [model.tabId], destination.windowKey)
      : moveTabToNewWindow(model.workspace, model.tabId)
  }
  // The strip can gain a desktop-only tab while the menu is open.
  if (!canMoveTabGroup(model.worktreeId, model.groupId)) {
    return { ok: false, code: 'group_unsupported' }
  }
  return runTabGroupMove(model.worktreeId, model.groupId, () =>
    destination
      ? moveGroupToWindow(model.workspace, model.groupId, model.thisWindowKey, destination)
      : moveGroupToNewWindow(model.workspace, model.groupId)
  )
}

/** Move to New Window and Move to Window for one tab, or for a whole group from its strip menu. */
export function TabWindowMenuItems({
  model,
  menuKind
}: {
  model: TabWindowMenuModel
  menuKind: 'context' | 'dropdown'
}): React.JSX.Element {
  const t = useTranslate()
  const Item = menuKind === 'context' ? ContextMenuItem : DropdownMenuItem
  const Sub = menuKind === 'context' ? ContextMenuSub : DropdownMenuSub
  const SubTrigger = menuKind === 'context' ? ContextMenuSubTrigger : DropdownMenuSubTrigger
  const isGroup = model.scope === 'group'
  const destinationItems = model.destinations.map((destination) => (
    <Item
      key={destination.windowKey}
      onSelect={() => runMove(() => moveToDestination(model, destination), t)}
    >
      <span className="max-w-52 truncate">
        {formatWindowLabel(destination.windowKey, model.snapshot, t)}
      </span>
    </Item>
  ))

  return (
    <>
      {model.canMoveToNewWindow ? (
        <Item onSelect={() => runMove(() => moveToDestination(model), t)}>
          <SquareArrowOutUpRight className="size-3.5 shrink-0" />
          {isGroup
            ? t('tabWindow.moveGroupToNewWindow', 'Move Group to New Window')
            : t('tabWindow.moveToNewWindow', 'Move to New Window')}
        </Item>
      ) : null}
      {model.destinations.length > 0 ? (
        <Sub>
          <SubTrigger className="[&>svg:last-child]:size-3.5">
            <AppWindow className="size-3.5 shrink-0" />
            {isGroup
              ? t('tabWindow.moveGroupToWindow', 'Move Group to Window')
              : t('tabWindow.moveToWindow', 'Move to Window')}
          </SubTrigger>
          {menuKind === 'context' ? (
            <ContextMenuSubContent animation="none" className={SUB_CONTENT_CLASS}>
              {destinationItems}
            </ContextMenuSubContent>
          ) : (
            <DropdownMenuSubContent className={SUB_CONTENT_CLASS}>
              {destinationItems}
            </DropdownMenuSubContent>
          )}
        </Sub>
      ) : null}
    </>
  )
}
