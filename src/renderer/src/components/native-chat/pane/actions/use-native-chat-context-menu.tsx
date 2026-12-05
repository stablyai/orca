import {
  useCallback,
  useRef,
  useState,
  type MouseEventHandler,
  type PointerEventHandler,
  type RefObject
} from 'react'
import { flushSync } from 'react-dom'
import {
  formatNativeChatQuote,
  nativeChatSelectionText,
  shadowTreeSelection
} from '../../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import { readNativeChatTranscriptSelection } from '../../selection-quotes/native-chat-transcript-selection'
import { Clipboard, Copy, Image as ImageIcon, SquareTerminal } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import {
  copyNativeChatImage,
  readNativeChatCopyImage,
  type NativeChatCopyImage
} from '../../media/images/native-chat-image-copy'
import { isMacPlatform } from '../routing/native-chat-shortcut'
import { formatOptionalPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useAppStore } from '@/store'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { findEditablePrimarySelectionPasteTarget } from '@/lib/clipboard/primary-selection/primary-selection-paste'
import { NativeChatCopyOrcaSessionIdMenuItem } from './NativeChatCopyOrcaSessionIdMenuItem'
import { NativeChatSelectionQuote } from '../../selection-quotes/NativeChatSelectionQuote'
import { NativeChatPaneMenuItems } from './NativeChatPaneMenuItems'
import { NativeChatStructuredPaneMenuItems } from './NativeChatStructuredPaneMenuItems'
import type { NativeChatComposerHandle } from '../../composer/native-chat-composer-types'
import { AgentSessionContinuationMenuItem } from '@/components/agent-session-continuation/AgentSessionContinuationMenuItem'
import { AgentSessionContextCopyMenuItem } from '@/components/terminal-pane/clipboard/AgentSessionContextCopyMenuItem'
import {
  noNativeChatContextMenuTarget,
  readNativeChatContextMenuTarget,
  type NativeChatContextMenuTarget,
  type NativeChatLinkContextResolver
} from './native-chat-context-menu-target'
import {
  NativeChatContextMenuTargetItems,
  NativeChatFindMenuItem
} from './NativeChatContextMenuItems'
import type { NativeChatFileLinkContext } from '../../links/actions/native-chat-file-link-context'
import { nativeChatLinkActions } from '../../links/actions/native-chat-link-target-actions'
import { openOwnedHttpLink } from '@/lib/browser/navigation/http-link-routing'
import type { NativeChatMessageListHandle } from '../../messages/actions/use-native-chat-reveal-latest'
import type { NativeChatRewindSurface } from '../../messages/actions/use-native-chat-rewind-host'
import { useNativeChatStandaloneMenu } from './use-native-chat-standalone-menu'
import type { NativeChatSessionMenuSource } from './use-native-chat-session-context-actions'

type NativeChatContextMenuState = {
  open: boolean
  point: { x: number; y: number }
  selectedText: string
  canPaste: boolean
  image?: NativeChatCopyImage
  target: NativeChatContextMenuTarget
  returnFocusTo: Element | null
}

export type UseNativeChatContextMenuArgs = {
  rootRef: RefObject<HTMLElement | null>
  composerRef: RefObject<NativeChatComposerHandle | null>
  enabled?: boolean
  /** Bridge-only escape hatch; structured sessions have no terminal view. */
  onSwitchToTerminal?: () => void
  /** Hand off a standalone structured chat; terminal panes supply their own action. */
  onHandOff?: () => void
  handOffDisabled?: boolean
  actions: NativeChatContextMenuActions
  showTerminalPaneActions?: boolean
  splitShortcutLabels?: { right: string; down: string }
  chatPane?: { tabId: string; worktreeId: string; groupId: string; sessionId: string }
  chatSession?: NativeChatSessionMenuSource
  /** A structured chat tab's Orca session ID; a chat in a terminal pane is that terminal's agent. */
  resolveOrcaSessionId?: () => Promise<string | null>
} & NativeChatContextMenuTargetArgs

export type NativeChatContextMenuTargetArgs = {
  messageListRef?: RefObject<Partial<Pick<NativeChatMessageListHandle, 'messageCopyText'>> | null>
  /** A function resolves per link, for a transcript whose rows come from several workspaces. */
  fileLinkContext?: NativeChatFileLinkContext | null | NativeChatLinkContextResolver
  rewind?: NativeChatRewindSurface
  onFind?: (returnFocusTo: Element | null) => void
}

export type NativeChatContextMenuActions = {
  onPaste: () => void
  onSplitRight: () => void
  onSplitDown: () => void
  canEqualizePaneSizes: boolean
  onEqualizePaneSizes: () => void
  canExpandPane: boolean
  isPaneExpanded: boolean
  onToggleExpand: () => void
  canContinueAgentSessionInNewSession: boolean
  onContinueAgentSessionInNewSession: () => void
  onCopyAgentSessionContext: () => void
  onSetTitle: () => void
  canClearPaneTitle: boolean
  onClearPaneTitle: () => void
  onCopyTerminalId: () => void
  onCopyPaneId: () => void
  canCopyAgentSessionId: boolean
  onCopyAgentSessionId: () => void
  canClosePane: boolean
  onClosePane: () => void
}

export const emptyNativeChatContextMenuActions: Omit<NativeChatContextMenuActions, 'onPaste'> = {
  onSplitRight: () => {},
  onSplitDown: () => {},
  canEqualizePaneSizes: false,
  onEqualizePaneSizes: () => {},
  canExpandPane: false,
  isPaneExpanded: false,
  onToggleExpand: () => {},
  canContinueAgentSessionInNewSession: false,
  onContinueAgentSessionInNewSession: () => {},
  onCopyAgentSessionContext: () => {},
  onSetTitle: () => {},
  canClearPaneTitle: false,
  onClearPaneTitle: () => {},
  onCopyTerminalId: () => {},
  onCopyPaneId: () => {},
  canCopyAgentSessionId: false,
  onCopyAgentSessionId: () => {},
  canClosePane: false,
  onClosePane: () => {}
}

export function useNativeChatContextMenu({
  rootRef,
  composerRef,
  enabled = true,
  onSwitchToTerminal,
  onHandOff,
  handOffDisabled,
  actions,
  showTerminalPaneActions = true,
  splitShortcutLabels,
  chatPane,
  chatSession,
  resolveOrcaSessionId,
  messageListRef,
  fileLinkContext = null,
  rewind,
  onFind
}: UseNativeChatContextMenuArgs): {
  onContextMenuCapture: MouseEventHandler<HTMLElement>
  onPointerDownCapture: PointerEventHandler<HTMLElement>
  menu: React.JSX.Element
} {
  const t = useTranslate()
  const menuOpenedAtRef = useRef(0)
  const [state, setState] = useState<NativeChatContextMenuState>({
    open: false,
    point: { x: 0, y: 0 },
    selectedText: '',
    canPaste: false,
    target: noNativeChatContextMenuTarget,
    returnFocusTo: null
  })
  const keybindings = useAppStore((s) => s.keybindings)
  const shortcutLabel = formatOptionalPrimaryShortcutLabel('terminal.toggleNativeChat', keybindings)
  const { image, target } = state
  const hasSelection = state.selectedText.trim().length > 0
  const hasEditItems =
    image !== undefined ||
    hasSelection ||
    state.canPaste ||
    Boolean(target.quoteText ?? target.link ?? target.codeText ?? target.messageText) ||
    (target.rewindItemId !== null && rewind !== undefined) ||
    target.slackPostedItemId !== null
  const hasSessionItems = onFind !== undefined || onHandOff !== undefined || showTerminalPaneActions
  const hasItems =
    hasEditItems || hasSessionItems || chatPane !== undefined || resolveOrcaSessionId !== undefined

  if (!enabled && state.open) {
    setState({ ...state, open: false, image: undefined })
  }

  const onContextMenuCapture = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      event.stopPropagation()
      if (opensNativeEditableMenu(event.target)) {
        // A cancelled event opens no native menu that could consume the hint.
        if (!event.defaultPrevented) {
          window.api.ui.markPlainTextContextMenuTarget()
        }
        return
      }
      event.preventDefault()
      if (!enabled) {
        return
      }
      menuOpenedAtRef.current = Date.now()
      const root = rootRef.current
      const selectedText = getNativeChatSelectedText(root)
      const missesSelection =
        selectedText !== '' && menuPointMissesSelection(event.clientX, event.clientY)
      // Native menus drop a selection the press missed; editors own theirs, so only a reply's goes.
      if (missesSelection && root && readNativeChatTranscriptSelection(root)) {
        window.getSelection()?.removeAllRanges()
      }
      setState({
        open: true,
        point: { x: event.clientX, y: event.clientY },
        selectedText: missesSelection ? '' : selectedText,
        canPaste: isEditableTarget(event.target),
        returnFocusTo: rootRef.current?.ownerDocument.activeElement ?? null,
        image: readNativeChatCopyImage(event.target),
        target: readNativeChatContextMenuTarget(event.target, {
          root: rootRef.current,
          composer: composerRef.current,
          messageList: messageListRef?.current ?? null,
          linkContext: fileLinkContext
        })
      })
    },
    [composerRef, enabled, fileLinkContext, messageListRef, rootRef]
  )

  const setOpen = useCallback((open: boolean) => {
    if (!open && Date.now() - menuOpenedAtRef.current < 100) {
      return
    }
    setState((prev) => ({ ...prev, open }))
  }, [])

  const standaloneMenu = useNativeChatStandaloneMenu({
    pane: showTerminalPaneActions ? undefined : chatPane,
    source: showTerminalPaneActions ? undefined : chatSession,
    close: () => setState((prev) => ({ ...prev, open: false }))
  })
  return {
    onContextMenuCapture,
    onPointerDownCapture: keepSelectionThroughMenuPress,
    menu: (
      <DropdownMenu open={enabled && state.open && hasItems} onOpenChange={setOpen} modal={false}>
        {/* Mounted here as the menu root adds no DOM; it steps aside while the menu is open. */}
        <NativeChatSelectionQuote
          rootRef={rootRef}
          composerRef={composerRef}
          enabled={enabled && !(state.open && hasItems)}
        />
        <DropdownMenuTrigger asChild>
          <button
            aria-hidden
            tabIndex={-1}
            className="pointer-events-none fixed size-px opacity-0"
            style={{ left: state.point.x, top: state.point.y }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          data-native-chat-context-menu=""
          className="min-w-56"
          sideOffset={0}
          align="start"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            // A closing menu must not clear a newly opened menu's target.
            setState((prev) =>
              prev.open
                ? prev
                : {
                    ...prev,
                    image: undefined,
                    target: noNativeChatContextMenuTarget,
                    returnFocusTo: null
                  }
            )
          }}
        >
          {image ? (
            <DropdownMenuItem onSelect={() => void copyNativeChatImage(image)}>
              <ImageIcon />
              {t('components.native-chat.composer.copyImage', 'Copy image')}
            </DropdownMenuItem>
          ) : null}
          {hasSelection ? (
            <DropdownMenuItem
              onSelect={() => void window.api.ui.writeClipboardText(state.selectedText)}
            >
              <Copy />
              {t('auto.components.nativeChat.contextMenu.copy', 'Copy')}
              <DropdownMenuShortcut>{isMacPlatform() ? '⌘C' : 'Ctrl+C'}</DropdownMenuShortcut>
            </DropdownMenuItem>
          ) : null}
          <NativeChatContextMenuTargetItems
            target={target}
            onQuote={(text) => {
              flushSync(() => setState((prev) => ({ ...prev, open: false })))
              composerRef.current?.appendText(formatNativeChatQuote(text))
            }}
            onSearch={(url) => {
              const root = rootRef.current
              const context =
                typeof fileLinkContext === 'function'
                  ? root && fileLinkContext(url, root)
                  : fileLinkContext
              // Open it as a link in this chat opens: the Open links setting and the chat's host decide where.
              const open = nativeChatLinkActions(url, context)?.primary
              void (open ? open.run() : openOwnedHttpLink(url, { sourceOwner: { kind: 'local' } }))
            }}
            rewind={rewind}
          />
          {state.canPaste ? (
            <DropdownMenuItem onSelect={() => actions.onPaste()}>
              <Clipboard />
              {t('auto.components.terminal.pane.TerminalContextMenu.0a917b591a', 'Paste')}
            </DropdownMenuItem>
          ) : null}
          {hasEditItems && hasSessionItems ? <DropdownMenuSeparator /> : null}
          {onFind ? <NativeChatFindMenuItem onSelect={() => onFind(state.returnFocusTo)} /> : null}
          {standaloneMenu.quickCommands}
          {onHandOff ? (
            <AgentSessionContinuationMenuItem disabled={handOffDisabled} onSelect={onHandOff} />
          ) : null}
          {standaloneMenu.sessionItems}
          {showTerminalPaneActions ? (
            <>
              {onSwitchToTerminal ? (
                <DropdownMenuItem onSelect={onSwitchToTerminal}>
                  <SquareTerminal />
                  {t(
                    'components.tab.bar.SortableTabContextMenu.switchToTerminalView',
                    'Continue in terminal'
                  )}
                  {shortcutLabel ? (
                    <DropdownMenuShortcut>{shortcutLabel}</DropdownMenuShortcut>
                  ) : null}
                </DropdownMenuItem>
              ) : null}
              {actions.canContinueAgentSessionInNewSession ? (
                <AgentSessionContinuationMenuItem
                  onSelect={actions.onContinueAgentSessionInNewSession}
                />
              ) : null}
              <AgentSessionContextCopyMenuItem onSelect={actions.onCopyAgentSessionContext} />
            </>
          ) : null}
          {chatPane ? (
            <NativeChatStructuredPaneMenuItems
              pane={chatPane}
              leadingSeparator={hasEditItems || hasSessionItems}
              splitShortcutLabels={splitShortcutLabels}
              resolveOrcaSessionId={resolveOrcaSessionId}
            />
          ) : null}
          {showTerminalPaneActions ? (
            <NativeChatPaneMenuItems actions={actions} splitShortcutLabels={splitShortcutLabels} />
          ) : !chatPane && resolveOrcaSessionId ? (
            <>
              {hasEditItems || hasSessionItems ? <DropdownMenuSeparator /> : null}
              <NativeChatCopyOrcaSessionIdMenuItem resolveOrcaSessionId={resolveOrcaSessionId} />
            </>
          ) : null}
        </DropdownMenuContent>
        {standaloneMenu.dialogs}
      </DropdownMenu>
    )
  }
}

function keepSelectionThroughMenuPress(event: React.PointerEvent<HTMLElement>): void {
  // Preserve selection on menu-opening presses; otherwise it collapses before contextmenu fires.
  if (
    (event.button === 2 || (isMacPlatform() && event.ctrlKey)) &&
    !opensNativeEditableMenu(event.target)
  ) {
    event.preventDefault()
  }
}

// Native menus act on what was pressed, so a selection the press missed is not offered.
function menuPointMissesSelection(x: number, y: number): boolean {
  const selection = window.getSelection()
  const shadow = selection ? shadowTreeSelection(selection) : null
  // Without the shadow root named, the caret resolves to the diff card's host, outside its rows.
  const caret = document.caretPositionFromPoint?.(
    x,
    y,
    shadow?.host.shadowRoot ? { shadowRoots: [shadow.host.shadowRoot] } : undefined
  )
  const node = caret?.offsetNode
  // A text control's caret offset counts its value, not DOM children, so it maps to no DOM point.
  if (
    !caret ||
    !selection?.rangeCount ||
    node instanceof HTMLInputElement ||
    node instanceof HTMLTextAreaElement
  ) {
    return false
  }
  return !(shadow?.range ?? selection.getRangeAt(0)).isPointInRange(caret.offsetNode, caret.offset)
}

// Why: only Chromium's own menu for a typing target carries the OS spellchecker's suggestions.
function opensNativeEditableMenu(target: EventTarget | null): boolean {
  return findEditablePrimarySelectionPasteTarget(target) !== null
}

function getNativeChatSelectedText(root: HTMLElement | null): string {
  const selection = window.getSelection()
  const shadow = selection ? shadowTreeSelection(selection) : null
  if (root && shadow) {
    return root.contains(shadow.host) ? selection!.toString() : ''
  }
  if (!root || !selection || selection.isCollapsed) {
    return ''
  }
  const anchor = selection.anchorNode
  const focus = selection.focusNode
  if (!nodeBelongsToRoot(anchor, root) || !nodeBelongsToRoot(focus, root)) {
    return ''
  }
  return nativeChatSelectionText(selection, root)
}

function nodeBelongsToRoot(node: Node | null, root: HTMLElement): boolean {
  if (!node) {
    return false
  }
  return root.contains(node)
}
