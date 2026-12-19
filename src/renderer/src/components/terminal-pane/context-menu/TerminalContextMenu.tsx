import { useRef } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { restoreFocusOnClose } from '@/lib/overlay-interaction/overlay-focus-ownership'
import { shouldIgnoreTerminalMenuPointerDownOutside } from './terminal-context-menu-dismiss'
import { TerminalContextMenuLinkActions } from './TerminalContextMenuLinkActions'
import type { TerminalContextMenuLinkTarget } from './terminal-context-menu-link-target'
import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { KeybindingOverrides } from '../../../../../shared/keybindings/types'
import type { TerminalQuickCommandMenuHost } from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'
import type { TerminalPaneAgentIdCopy } from './terminal-pane-context-menu-types'
import { TerminalContextMenuItems } from './TerminalContextMenuItems'

export type TerminalContextMenuProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  menuPoint: { x: number; y: number }
  menuOpenedAtRef: React.RefObject<number>
  canClosePane: boolean
  closePaneLabel: string
  canExpandPane: boolean
  menuPaneIsExpanded: boolean
  linkTarget?: TerminalContextMenuLinkTarget | null
  onOpenLinkTarget?: () => void
  onCopyLinkTarget?: () => void
  onRevealLinkTarget?: () => void
  onCopy: () => void
  /** The selection to add and the workspace whose chats can take it; null with no selection. */
  addToChat: { worktreeId: string; quote: string } | null
  onSelectAll: () => void
  onPaste: () => void
  onSplitRight: () => void
  onSplitDown: () => void
  keybindings: KeybindingOverrides
  canEqualizePaneSizes: boolean
  onEqualizePaneSizes: () => void
  onClosePane: () => void
  onClearScreen: () => void
  onResetTerminal: () => void
  canContinueAgentSessionInNewSession: boolean
  onContinueAgentSessionInNewSession: () => void
  onForkAgentSession: () => void
  /** True when this pane may switch between the terminal and native chat views.
   *  Structured sessions are excluded — they have no terminal underneath. */
  canToggleNativeChat: boolean
  isNativeChatView: boolean
  onToggleNativeChat: () => void
  /** Agents that cannot toggle in place may still continue their conversation in a new chat. */
  canResumeInNewNativeChat: boolean
  onResumeInNewNativeChat: () => void
  onCopyAgentSessionContext: () => void
  quickCommandHosts: TerminalQuickCommandMenuHost[]
  quickCommandHostLoadFailed: boolean
  quickCommandHostOwnershipPending: boolean
  quickCommandRepoLabel: string | null
  onQuickCommand: (command: TerminalQuickCommand, historyId: string) => void
  onAddQuickCommand: (hostId: ExecutionHostId) => void
  onToggleExpand: () => void
  onSetTitle: () => void
  onClearPaneTitle: () => void
  canClearPaneTitle: boolean
  onCopyTerminalId: () => void
  onCopyPaneId: () => void
  canCopyAgentSessionId: boolean
  onCopyAgentSessionId: () => void
  /** Copies `orca_session_id:<id>` from the pane's host; absent where the menu has no agent. */
  agentIdCopy?: TerminalPaneAgentIdCopy
  onRestoreTerminalFocus: () => void
}

export default function TerminalContextMenu(props: TerminalContextMenuProps): React.JSX.Element {
  const { open, onOpenChange, menuPoint, menuOpenedAtRef, onRestoreTerminalFocus } = props
  const outsideDismissAtRef = useRef(0)
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && Date.now() - menuOpenedAtRef.current < 100) {
          return
        }
        onOpenChange(nextOpen)
      }}
      modal={false}
    >
      <DropdownMenuTrigger asChild>
        <button
          aria-hidden
          tabIndex={-1}
          className="pointer-events-none absolute size-px opacity-0"
          style={{ left: menuPoint.x, top: menuPoint.y }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        className="min-w-60"
        sideOffset={0}
        align="start"
        onCloseAutoFocus={(event) =>
          restoreFocusOnClose(event, () => {
            // Only reclaim xterm focus after Escape or item selection.
            if (outsideDismissAtRef.current <= menuOpenedAtRef.current) {
              onRestoreTerminalFocus()
            }
          })
        }
        onFocusOutside={(e) => {
          // xterm reclaiming focus after contextmenu is not an outside dismissal.
          e.preventDefault()
        }}
        onPointerDownOutside={(e) => {
          if (
            shouldIgnoreTerminalMenuPointerDownOutside({
              openedAtMs: menuOpenedAtRef.current,
              nowMs: Date.now()
            })
          ) {
            e.preventDefault()
            return
          }
          outsideDismissAtRef.current = Date.now()
        }}
      >
        {props.linkTarget ? (
          <TerminalContextMenuLinkActions
            linkTarget={props.linkTarget}
            onOpenLinkTarget={props.onOpenLinkTarget}
            onCopyLinkTarget={props.onCopyLinkTarget}
            onRevealLinkTarget={props.onRevealLinkTarget}
          />
        ) : null}
        <TerminalContextMenuItems {...props} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
