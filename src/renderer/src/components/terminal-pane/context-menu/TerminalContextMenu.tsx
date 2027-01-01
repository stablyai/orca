import { useMemo, useRef } from 'react'
import { RestorePaneDraftMenuItem } from './RestorePaneDraftMenuItem'
import {
  Clipboard,
  Copy,
  Eraser,
  GitFork,
  Maximize2,
  MessageSquare,
  Minimize2,
  Rows2,
  PanelsTopLeft,
  Quote,
  Columns2,
  RotateCcw,
  SquareTerminal,
  TextCursorInput,
  TextSelect,
  X
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { shouldIgnoreTerminalMenuPointerDownOutside } from './terminal-context-menu-dismiss'
import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  formatOptionalPrimaryShortcutLabel,
  formatPrimaryShortcutLabel
} from '@/lib/keyboard/useShortcutLabel'
import type { KeybindingOverrides } from '../../../../../shared/keybindings/types'
import { useTranslate } from '@/i18n/use-translate'
import { AgentSessionContinuationMenuItem } from '../../agent-session-continuation/AgentSessionContinuationMenuItem'
import { AgentSessionContextCopyMenuItem } from '../clipboard/AgentSessionContextCopyMenuItem'
import { CopyIdSubmenu } from '../clipboard/CopyIdSubmenu'
import type { TerminalQuickCommandMenuHost } from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'
import { TerminalQuickCommandsSubmenu } from '../quick-commands/TerminalQuickCommandsSubmenu'
import { AddToChatSubmenu } from '../../native-chat/selection-quotes/AddToChatMenu'
import type { TerminalPaneAgentIdCopy } from './terminal-pane-context-menu-types'
import { CopyOrcaIdMenuItem } from '../../native-chat/pane/actions/NativeChatCopyOrcaSessionIdMenuItem'
import { CliChatResumeMenuItem } from '../../tab-bar/session-actions/CliChatResumeMenuItem'

type TerminalContextMenuProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  menuPoint: { x: number; y: number }
  menuOpenedAtRef: React.RefObject<number>
  canClosePane: boolean
  closePaneLabel: string
  canExpandPane: boolean
  menuPaneIsExpanded: boolean
  onCopy: () => void
  /** The selection to add and the workspace whose chats can take it; null with no selection. */
  addToChat: { worktreeId: string; quote: string } | null
  onSelectAll: () => void
  onPaste: () => void
  /** Absent in the chat view, which has no terminal prompt to insert into. */
  onInsertAgentShellCommand?: () => void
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
  draftPaneKey: string | null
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
        onCloseAutoFocus={(e) => {
          // Keep xterm focused instead of Radix's hidden trigger.
          e.preventDefault()
          // Outside clicks release terminal focus; only reclaim after Escape or item selection.
          if (outsideDismissAtRef.current <= menuOpenedAtRef.current) {
            onRestoreTerminalFocus()
          }
        }}
        onFocusOutside={(e) => {
          // xterm reclaiming focus after contextmenu is not an outside dismissal.
          e.preventDefault()
        }}
        onEscapeKeyDown={(e) => {
          // xterm still has the focus, so the Escape that closes the menu would also reach the program.
          if (open && Date.now() - menuOpenedAtRef.current >= 100) {
            e.stopPropagation()
          }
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
        <TerminalContextMenuItems {...props} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// Build menu rows only when Radix mounts the open content, after terminal activation.
function TerminalContextMenuItems({
  onOpenChange,
  canClosePane,
  closePaneLabel,
  canExpandPane,
  menuPaneIsExpanded,
  onCopy,
  addToChat,
  onSelectAll,
  onPaste,
  onInsertAgentShellCommand,
  onSplitRight,
  onSplitDown,
  keybindings,
  canEqualizePaneSizes,
  onEqualizePaneSizes,
  onClosePane,
  onClearScreen,
  onResetTerminal,
  canContinueAgentSessionInNewSession,
  onContinueAgentSessionInNewSession,
  onForkAgentSession,
  canToggleNativeChat,
  draftPaneKey,
  isNativeChatView,
  onToggleNativeChat,
  canResumeInNewNativeChat,
  onResumeInNewNativeChat,
  onCopyAgentSessionContext,
  quickCommandHosts,
  quickCommandHostLoadFailed,
  quickCommandHostOwnershipPending,
  quickCommandRepoLabel,
  onQuickCommand,
  onAddQuickCommand,
  onToggleExpand,
  onCopyTerminalId,
  onCopyPaneId,
  canCopyAgentSessionId,
  onCopyAgentSessionId,
  agentIdCopy
}: TerminalContextMenuProps): React.JSX.Element {
  const t = useTranslate()
  // Why: one primary binding prevents Windows/Linux shortcut labels from forcing row wraps.
  const shortcuts = useMemo(
    () => ({
      copy: formatPrimaryShortcutLabel('terminal.copySelection', keybindings),
      selectAll: formatPrimaryShortcutLabel('terminal.selectAll', keybindings),
      paste: formatPrimaryShortcutLabel('terminal.paste', keybindings),
      splitRight: formatPrimaryShortcutLabel('terminal.splitRight', keybindings),
      splitDown: formatPrimaryShortcutLabel('terminal.splitDown', keybindings),
      equalize: formatOptionalPrimaryShortcutLabel('terminal.equalizePaneSizes', keybindings),
      expand: formatPrimaryShortcutLabel('terminal.expandPane', keybindings),
      copySessionId: formatOptionalPrimaryShortcutLabel('terminal.copySessionId', keybindings),
      insertAgentShellCommand: formatOptionalPrimaryShortcutLabel(
        'terminal.insertAgentShellCommand',
        keybindings
      ),
      close: formatPrimaryShortcutLabel('terminal.closePane', keybindings),
      nativeChat: formatOptionalPrimaryShortcutLabel('terminal.toggleNativeChat', keybindings)
    }),
    [keybindings]
  )
  return (
    <>
      <DropdownMenuItem onSelect={onCopy}>
        <Copy />
        {t('auto.components.terminal.pane.TerminalContextMenu.f3eeb1de13', 'Copy')}
        <DropdownMenuShortcut>{shortcuts.copy}</DropdownMenuShortcut>
      </DropdownMenuItem>
      {addToChat ? (
        <AddToChatSubmenu {...addToChat} launchSource="terminal_context_menu" />
      ) : (
        <DropdownMenuItem disabled>
          <Quote />
          {t('components.native-chat.addSelectionToChat', 'Add to Chat')}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onSelect={onSelectAll}>
        <TextSelect />
        {t('auto.components.terminal.pane.TerminalContextMenu.selectAll', 'Select All')}
        <DropdownMenuShortcut>{shortcuts.selectAll}</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onPaste}>
        <Clipboard />
        {t('auto.components.terminal.pane.TerminalContextMenu.0a917b591a', 'Paste')}
        <DropdownMenuShortcut>{shortcuts.paste}</DropdownMenuShortcut>
      </DropdownMenuItem>
      {onInsertAgentShellCommand ? (
        <DropdownMenuItem onSelect={onInsertAgentShellCommand}>
          <TextCursorInput />
          {t(
            'components.terminalPane.TerminalContextMenu.insertAgentShellCommand',
            'Insert Agent ! Command'
          )}
          {shortcuts.insertAgentShellCommand ? (
            <DropdownMenuShortcut>{shortcuts.insertAgentShellCommand}</DropdownMenuShortcut>
          ) : null}
        </DropdownMenuItem>
      ) : null}
      <TerminalQuickCommandsSubmenu
        hosts={quickCommandHosts}
        hostLoadFailed={quickCommandHostLoadFailed}
        hostOwnershipPending={quickCommandHostOwnershipPending}
        repoLabel={quickCommandRepoLabel}
        onRun={onQuickCommand}
        onClose={() => onOpenChange(false)}
        onAdd={onAddQuickCommand}
      />
      <DropdownMenuSeparator />
      {canContinueAgentSessionInNewSession ? (
        <AgentSessionContinuationMenuItem onSelect={onContinueAgentSessionInNewSession} />
      ) : null}
      <DropdownMenuItem onSelect={onForkAgentSession}>
        <GitFork />
        {t('auto.components.terminal.pane.TerminalContextMenu.8a7ddb8b8a', 'Fork Agent')}
      </DropdownMenuItem>
      <AgentSessionContextCopyMenuItem onSelect={onCopyAgentSessionContext} />
      {draftPaneKey && <RestorePaneDraftMenuItem paneKey={draftPaneKey} />}
      {canToggleNativeChat ? (
        <DropdownMenuItem onSelect={onToggleNativeChat}>
          {isNativeChatView ? <SquareTerminal /> : <MessageSquare />}
          {isNativeChatView
            ? t(
                'components.tab.bar.SortableTabContextMenu.switchToTerminalView',
                'Continue in Terminal'
              )
            : t('components.tab.bar.SortableTabContextMenu.switchToChatView', 'Continue in Chat')}
          {shortcuts.nativeChat ? (
            <DropdownMenuShortcut>{shortcuts.nativeChat}</DropdownMenuShortcut>
          ) : null}
        </DropdownMenuItem>
      ) : canResumeInNewNativeChat ? (
        <CliChatResumeMenuItem Item={DropdownMenuItem} onSelect={onResumeInNewNativeChat} />
      ) : null}
      <DropdownMenuSeparator />
      <DropdownMenuItem className="whitespace-nowrap" onSelect={onSplitRight}>
        <Columns2 />
        {t('auto.components.terminal.pane.TerminalContextMenu.20e565d865', 'Split Pane Right')}
        <DropdownMenuShortcut>{shortcuts.splitRight}</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuItem className="whitespace-nowrap" onSelect={onSplitDown}>
        <Rows2 />
        {t('auto.components.terminal.pane.TerminalContextMenu.98bccf4fa2', 'Split Pane Down')}
        <DropdownMenuShortcut>{shortcuts.splitDown}</DropdownMenuShortcut>
      </DropdownMenuItem>
      {canEqualizePaneSizes && (
        <DropdownMenuItem onSelect={onEqualizePaneSizes}>
          <PanelsTopLeft />
          {t('auto.components.terminal.pane.TerminalContextMenu.06c2b0f043', 'Equalize Panes')}
          {shortcuts.equalize ? (
            <DropdownMenuShortcut>{shortcuts.equalize}</DropdownMenuShortcut>
          ) : null}
        </DropdownMenuItem>
      )}
      {canExpandPane && (
        <DropdownMenuItem onSelect={onToggleExpand}>
          {menuPaneIsExpanded ? <Minimize2 /> : <Maximize2 />}
          {menuPaneIsExpanded
            ? t('auto.components.terminal.pane.TerminalContextMenu.df766809e0', 'Collapse Pane')
            : t('auto.components.terminal.pane.TerminalContextMenu.925f49f210', 'Expand Pane')}
          <DropdownMenuShortcut>{shortcuts.expand}</DropdownMenuShortcut>
        </DropdownMenuItem>
      )}
      {canClosePane && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={onClosePane}>
            <X />
            {closePaneLabel}
            <DropdownMenuShortcut>{shortcuts.close}</DropdownMenuShortcut>
          </DropdownMenuItem>
        </>
      )}
      <DropdownMenuSeparator />
      <CopyIdSubmenu>
        {canCopyAgentSessionId ? (
          <DropdownMenuItem onSelect={onCopyAgentSessionId}>
            {t('components.terminalPane.TerminalContextMenu.copySessionId', 'Copy Session ID')}
            {shortcuts.copySessionId ? (
              <DropdownMenuShortcut>{shortcuts.copySessionId}</DropdownMenuShortcut>
            ) : null}
          </DropdownMenuItem>
        ) : null}
        {agentIdCopy ? (
          <CopyOrcaIdMenuItem
            resolveOrcaSessionId={agentIdCopy.resolve}
            onSettled={agentIdCopy.focusPane}
            copy={{
              label: t(
                'components.terminalPane.TerminalContextMenu.copyOrcaSessionId',
                'Copy Orca Session ID'
              ),
              tooltip: t(
                'components.terminalPane.TerminalContextMenu.orcaSessionIdTooltip',
                "Orca's ID for this agent, separate from the agent CLI's own session ID. Agents use it to refer to each other through Orca."
              ),
              copied: t(
                'components.terminalPane.TerminalContextMenu.orcaSessionIdCopied',
                'Orca session ID copied'
              ),
              failed: t(
                'components.terminalPane.TerminalContextMenu.orcaSessionIdCopyFailed',
                'Unable to copy Orca session ID'
              )
            }}
          />
        ) : null}
        <DropdownMenuItem onSelect={onCopyTerminalId}>
          {t(
            'auto.components.terminal.pane.TerminalContextMenu.copyTerminalId',
            'Copy Terminal ID'
          )}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onCopyPaneId}>
          {t('auto.components.terminal.pane.TerminalContextMenu.2cf85a6a55', 'Copy Pane ID')}
        </DropdownMenuItem>
      </CopyIdSubmenu>
      <DropdownMenuItem onSelect={onClearScreen}>
        <Eraser />
        {t('auto.components.terminal.pane.TerminalContextMenu.b4cdd9314e', 'Clear Screen')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onResetTerminal}>
        <RotateCcw />
        {t('auto.components.terminal.pane.TerminalContextMenu.resetTerminal', 'Reset Terminal')}
      </DropdownMenuItem>
    </>
  )
}
