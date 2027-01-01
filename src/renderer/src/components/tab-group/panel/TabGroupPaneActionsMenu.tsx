import { useEffect, useRef, useState, type RefObject } from 'react'
import { PaneMenuEndItems, type PaneExpansion } from '@/components/pane-header/PaneExpandAndClose'
import { Ellipsis } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useNativeChatQuickCommandsMenu } from '../../native-chat/pane/actions/use-native-chat-quick-commands-menu'
import { focusStripActionsReturnTarget } from './strip-actions-return-focus'
import { isGroupFocusedInStore } from './is-group-focused-in-store'
import { TabWindowMenuItems } from '../../tab-bar/pane-actions/TabWindowMenuItems'
import { RecentlyClosedTabsMenu } from './RecentlyClosedTabsMenu'
import { useRecentlyClosedTabs } from './use-recently-closed-tabs'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { useTabWindowMenuModel } from '../../tab-bar/pane-actions/tab-window-menu-model'

type TabGroupPaneActionsMenuProps = {
  isFocused: boolean
  expansion?: PaneExpansion
  onCloseGroup?: () => void
  hasQuickCommandsTarget?: boolean
  open?: boolean
  onOpenChange?: (next: boolean) => void
  worktreeId: string
  groupId: string
  /** The strip's quick-command slot; when a narrow strip hides it, this menu offers quick commands instead. */
  quickCommandsSlotRef: RefObject<HTMLElement | null>
}

/** Mounted only while the menu is open, so the window-move model is read once per open. */
function PaneActionsMenuBody({
  expansion,
  quickCommandsMenu,
  worktreeId,
  groupId,
  onCloseGroup
}: {
  expansion?: PaneExpansion
  quickCommandsMenu: React.ReactNode
  worktreeId: string
  groupId: string
  onCloseGroup?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const windowModel = useTabWindowMenuModel({ worktreeId, tabId: null, groupId, scope: 'group' })
  const hasWindowItems =
    windowModel !== null && (windowModel.canMoveToNewWindow || windowModel.destinations.length > 0)
  const hasQuickCommands = Boolean(quickCommandsMenu)
  const closedTabs = useRecentlyClosedTabs(worktreeId)
  const hasClosedTabsMenu = closedTabs.length > 0 || worktreeId !== FLOATING_TERMINAL_WORKTREE_ID
  return (
    <>
      {quickCommandsMenu}
      {hasClosedTabsMenu ? (
        <>
          {hasQuickCommands ? <DropdownMenuSeparator /> : null}
          <RecentlyClosedTabsMenu worktreeId={worktreeId} tabs={closedTabs} />
        </>
      ) : null}
      {windowModel && hasWindowItems ? (
        <>
          {hasQuickCommands || hasClosedTabsMenu ? <DropdownMenuSeparator /> : null}
          <TabWindowMenuItems model={windowModel} menuKind="dropdown" />
        </>
      ) : null}
      <PaneMenuEndItems
        expansion={expansion}
        leadingSeparator={hasQuickCommands || hasClosedTabsMenu || hasWindowItems}
        close={
          onCloseGroup
            ? {
                label: t(
                  'auto.components.tab.group.TabGroupPanel.closePaneColumn',
                  'Close split pane'
                ),
                run: onCloseGroup
              }
            : undefined
        }
      />
    </>
  )
}

function isSlotHidden(slot: HTMLElement | null): boolean {
  return Boolean(
    slot && slot.childElementCount > 0 && getComputedStyle(slot).visibility === 'hidden'
  )
}

export function TabGroupPaneActionsMenu({
  isFocused,
  expansion,
  onCloseGroup,
  hasQuickCommandsTarget = true,
  open: controlledOpen,
  onOpenChange: onControlledOpenChange,
  worktreeId,
  groupId,
  quickCommandsSlotRef
}: TabGroupPaneActionsMenuProps): React.JSX.Element {
  const t = useTranslate()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const requestedOpen = controlledOpen ?? uncontrolledOpen
  // Why: the strip stays mounted when focus or the workspace moves away; never show it for a stale group.
  const open = requestedOpen && isFocused
  const setOpen = onControlledOpenChange ?? setUncontrolledOpen
  const [offerQuickCommandsSubmenu, setOfferQuickCommandsSubmenu] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const returningToPane = useRef(false)
  const quickCommands = useNativeChatQuickCommandsMenu(
    hasQuickCommandsTarget ? { worktreeId, groupId } : undefined,
    () => setOpen(false),
    (event) => {
      // The menu row that opened the editor is gone, so Radix would drop focus on body.
      event.preventDefault()
      requestAnimationFrame(() =>
        focusStripActionsReturnTarget({
          trigger: triggerRef.current,
          stillOwned: () => isGroupFocusedInStore(worktreeId, groupId)
        })
      )
    },
    offerQuickCommandsSubmenu ? 'submenu' : 'add-only'
  )
  const handleOpenChange = (next: boolean): void => {
    // Why: the menu renders in a portal, so check the strip's container-query result when it opens.
    setOfferQuickCommandsSubmenu(next ? isSlotHidden(quickCommandsSlotRef.current) : false)
    setOpen(next)
  }
  useEffect(() => {
    if (!isFocused && requestedOpen) {
      setOpen(false)
    }
  }, [isFocused, requestedOpen, setOpen])

  // Close the portaled menu if CSS hides its trigger while open (e.g. widening a narrow single pane),
  // and offer quick commands once they arrive in the slot a narrow strip hides.
  useEffect(() => {
    if (!open || typeof ResizeObserver === 'undefined') {
      return
    }
    const trigger = triggerRef.current
    if (!trigger) {
      return
    }
    const slot = quickCommandsSlotRef.current
    const sync = (): void => {
      if (trigger.checkVisibility?.() === false) {
        setOpen(false)
        return
      }
      setOfferQuickCommandsSubmenu(isSlotHidden(slot))
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(trigger)
    if (slot) {
      observer.observe(slot)
    }
    return () => observer.disconnect()
  }, [open, setOpen, quickCommandsSlotRef])

  return (
    <>
      <Tooltip>
        <DropdownMenu modal={false} open={open} onOpenChange={handleOpenChange}>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button
                ref={triggerRef}
                type="button"
                data-pane-actions-menu-trigger=""
                aria-label={t('auto.components.tab.group.TabGroupPanel.9acaf92093', 'Pane Actions')}
                onClick={(event) => {
                  event.stopPropagation()
                }}
                className="my-auto flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <Ellipsis className="size-4" />
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <DropdownMenuContent
            align="end"
            side="bottom"
            sideOffset={4}
            onCloseAutoFocus={(event) => {
              if (
                returningToPane.current ||
                !isFocused ||
                triggerRef.current?.checkVisibility?.() === false
              ) {
                event.preventDefault()
              }
              returningToPane.current = false
            }}
          >
            <PaneActionsMenuBody
              expansion={
                expansion && {
                  expanded: expansion.expanded,
                  toggle: () => {
                    returningToPane.current = true
                    expansion.toggle()
                  }
                }
              }
              quickCommandsMenu={open ? quickCommands.menu : null}
              worktreeId={worktreeId}
              groupId={groupId}
              onCloseGroup={onCloseGroup}
            />
          </DropdownMenuContent>
        </DropdownMenu>
        <TooltipContent side="bottom" sideOffset={6}>
          {t('auto.components.tab.group.TabGroupPanel.9acaf92093', 'Pane Actions')}
        </TooltipContent>
      </Tooltip>
      {quickCommands.dialog}
    </>
  )
}
