import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { WorktreeContextMenuModel } from './use-worktree-context-menu-model'
import { WorktreeContextMenuOverlays } from './WorktreeContextMenuOverlays'
import { WorktreeContextMenuItems } from './WorktreeContextMenuItems'
import type { AgentRowMenuState } from '../agent-row-menu/use-agent-row-menu'
import { AgentRowMenuItems } from '../agent-row-menu/AgentRowMenuItems'
import {
  shouldShowWorktreeContextMenuDeleteShortcut,
  useWorktreeContextMenuDeleteShortcut
} from './use-worktree-context-menu-delete-shortcut'

export function WorktreeContextMenuPopup({
  model,
  agentMenu
}: {
  model: WorktreeContextMenuModel
  agentMenu: AgentRowMenuState
}): React.JSX.Element {
  const {
    contentClassName,
    contextMenuOpenedAtRef,
    menuOpen,
    menuPoint,
    suppressOpeningPointerEvent
  } = model
  const { session } = agentMenu
  const t = useTranslate()
  // The shortcut follows the Delete item, which agent menus and agent-row fallbacks leave out.
  useWorktreeContextMenuDeleteShortcut({
    enabled:
      menuOpen &&
      !session &&
      !agentMenu.hideWorkspaceRemoval &&
      !model.contextDeletePending &&
      shouldShowWorktreeContextMenuDeleteShortcut({
        isMultiContext: model.isMultiContext,
        worktree: model.worktree,
        batchDeleteCount: model.batchDeleteWorktrees.length
      }),
    onDelete: model.handleDelete
  })
  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={agentMenu.handleOpenChange} modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            aria-hidden
            tabIndex={-1}
            className="pointer-events-none absolute size-px opacity-0"
            style={{ left: menuPoint.x, top: menuPoint.y }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className={cn('min-w-52', contentClassName)}
          sideOffset={0}
          align="start"
          onPointerUpCapture={suppressOpeningPointerEvent}
          onPointerDownCapture={(event) => {
            if (event.button === 0) {
              contextMenuOpenedAtRef.current = null
            }
          }}
          onMouseUpCapture={suppressOpeningPointerEvent}
          onClickCapture={suppressOpeningPointerEvent}
          onKeyDownCapture={session ? agentMenu.handleKeyDownCapture : undefined}
          onOpenAutoFocus={agentMenu.handleOpenAutoFocus}
          onCloseAutoFocus={agentMenu.handleCloseAutoFocus}
          onInteractOutside={agentMenu.handleInteractOutside}
          {...(session && {
            'aria-labelledby': undefined,
            'aria-label': t('components.sidebar.agentRowMenu.ariaLabel', 'Agent: {{name}}', {
              name: session.label
            })
          })}
        >
          {session ? (
            <AgentRowMenuItems
              key={session.generation}
              model={model}
              menu={agentMenu}
              session={session}
            />
          ) : (
            <WorktreeContextMenuItems
              model={model}
              hideWorkspaceRemoval={agentMenu.hideWorkspaceRemoval}
            />
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <WorktreeContextMenuOverlays model={model} />
    </>
  )
}
