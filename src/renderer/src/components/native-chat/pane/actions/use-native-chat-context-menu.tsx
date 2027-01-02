import type { PaneEndActions } from '@/components/pane-header/PaneExpandAndClose'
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
import { Clipboard, Copy, Image as ImageIcon, MessageSquare, SquareTerminal } from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut
} from '@/components/ui/dropdown-menu'
import { DropdownMenuPointAnchor } from '@/components/ui/dropdown-menu-point-anchor'
import { useTranslate } from '@/i18n/use-translate'
import {
  copyNativeChatImage,
  readNativeChatCopyImage,
  type NativeChatCopyImage
} from '../../media/images/native-chat-image-copy'
import { readNativeChatImageAnnotate } from '../../media/images/native-chat-image-annotate'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import { formatOptionalPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { findEditablePrimarySelectionPasteTarget } from '@/lib/clipboard/primary-selection/primary-selection-paste'
import { NativeChatCopyOrcaSessionIdMenuItem } from './NativeChatCopyOrcaSessionIdMenuItem'
import { NativeChatSelectionQuote } from '../../selection-quotes/NativeChatSelectionQuote'
import { NativeChatPaneMenuItems } from './NativeChatPaneMenuItems'
import { NativeChatStructuredPaneMenuItems } from './NativeChatStructuredPaneMenuItems'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import { isPaneHeaderButtonsTarget } from '@/components/pane-header/PaneHeaderButtons'
import { NativeChatHandOffMenuItem } from './NativeChatHandOffMenuItem'
import type { NativeChatHandOff } from './use-native-chat-hand-off'
import { AgentSessionContextCopyMenuItem } from '@/components/terminal-pane/clipboard/AgentSessionContextCopyMenuItem'
import {
  noNativeChatContextMenuTarget,
  readNativeChatContextMenuTarget,
  type NativeChatContextMenuTarget,
  type NativeChatLinkContextResolver
} from './native-chat-context-menu-target'
import {
  NativeChatContextMenuTargetItems,
  NativeChatFindMenuItem,
  NativeChatSelectionCopyMenuItem
} from './NativeChatContextMenuItems'
import type { NativeChatFileLinkContext } from '../../links/actions/native-chat-file-link-context'
import type { NativeChatMessageListHandle } from '../../messages/actions/use-native-chat-reveal-latest'
import { startNativeChatReply } from '../../composer/reply/native-chat-reply-context'
import type { NativeChatRewindSurface } from '../../messages/actions/use-native-chat-rewind-host'
import { useNativeChatStandaloneMenu } from './use-native-chat-standalone-menu'
import { useNativeChatShownChat } from '../ownership/use-native-chat-shown-chat'
import type { NativeChatSessionMenuSource } from './use-native-chat-session-context-actions'

type NativeChatContextMenuState = {
  open: boolean
  /** The chat it was opened in; its targets mean nothing in another one. */
  shownChat: string | undefined
  point: { x: number; y: number }
  selectedText: string
  canPaste: boolean
  image?: NativeChatCopyImage
  /** Opens the annotator for the image under the pointer; absent when it can't be drawn on. */
  annotateImage?: () => boolean
  target: NativeChatContextMenuTarget
  returnFocusTo: Element | null
}

export type UseNativeChatContextMenuArgs = {
  rootRef: RefObject<HTMLElement | null>
  composerRef: RefObject<NativeChatComposerHandle | null>
  enabled?: boolean
  /** Bridge-only escape hatch; structured sessions have no terminal view. */
  onSwitchToTerminal?: () => void
  actions: NativeChatContextMenuActions
  showTerminalPaneActions?: boolean
  splitShortcutLabels?: { right: string; down: string }
  chatPane?: { tabId: string; worktreeId: string; groupId: string; sessionId: string }
  chatSession?: NativeChatSessionMenuSource
  handOff?: NativeChatHandOff
  /** A structured chat tab's Orca session ID; a chat in a terminal pane is that terminal's agent. */
  resolveOrcaSessionId?: () => Promise<string | null>
} & NativeChatContextMenuTargetArgs

type NativeChatContextMenuTargetArgs = {
  messageListRef?: RefObject<Partial<
    Pick<NativeChatMessageListHandle, 'messageCopyText' | 'messageReplyBot'>
  > | null>
  /** A function resolves per link, for a transcript whose rows come from several workspaces. */
  fileLinkContext?: NativeChatFileLinkContext | null | NativeChatLinkContextResolver
  rewind?: NativeChatRewindSurface
  onFind?: (returnFocusTo: Element | null) => void
}

export type NativeChatContextMenuActions = PaneEndActions & {
  onPaste: () => void
  onSplitRight: () => void
  onSplitDown: () => void
  canEqualizePaneSizes: boolean
  onEqualizePaneSizes: () => void
  /** A bridged chat's hand-off; a structured chat supplies `handOff` instead. */
  onHandOff?: () => void
  onCopyAgentSessionContext: () => void
  onCopyTerminalId: () => void
  onCopyPaneId: () => void
  canCopyAgentSessionId: boolean
  onCopyAgentSessionId: () => void
}

export const emptyNativeChatContextMenuActions: Omit<NativeChatContextMenuActions, 'onPaste'> = {
  onSplitRight: () => {},
  onSplitDown: () => {},
  canEqualizePaneSizes: false,
  onEqualizePaneSizes: () => {},
  onCopyAgentSessionContext: () => {},
  onCopyTerminalId: () => {},
  onCopyPaneId: () => {},
  canCopyAgentSessionId: false,
  onCopyAgentSessionId: () => {}
}

export function useNativeChatContextMenu({
  rootRef,
  composerRef,
  enabled = true,
  onSwitchToTerminal,
  actions,
  showTerminalPaneActions = true,
  splitShortcutLabels,
  chatPane,
  chatSession,
  handOff,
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
  const shownChat = useNativeChatShownChat()
  const [state, setState] = useState<NativeChatContextMenuState>({
    open: false,
    shownChat,
    point: { x: 0, y: 0 },
    selectedText: '',
    canPaste: false,
    target: noNativeChatContextMenuTarget,
    returnFocusTo: null
  })
  const keybindings = useAppStoreKey('keybindings')
  const shortcutLabel = formatOptionalPrimaryShortcutLabel('terminal.toggleNativeChat', keybindings)
  const { image, annotateImage, target } = state
  const hasSelection = state.selectedText.trim().length > 0
  const hasEditItems =
    image !== undefined ||
    annotateImage !== undefined ||
    hasSelection ||
    state.canPaste ||
    Boolean(target.quoteText ?? target.link ?? target.codeText ?? target.messageText) ||
    (target.rewindItemId !== null && rewind !== undefined) ||
    target.slackPostedItemId !== null
  const hasSessionItems = onFind !== undefined || showTerminalPaneActions
  const hasItems =
    hasEditItems || hasSessionItems || chatPane !== undefined || resolveOrcaSessionId !== undefined

  if (state.open && (!enabled || state.shownChat !== shownChat)) {
    setState({ ...state, open: false, image: undefined, annotateImage: undefined })
  }

  const onContextMenuCapture = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      if (isPaneHeaderButtonsTarget(event.target)) {
        return
      }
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
        shownChat,
        point: { x: event.clientX, y: event.clientY },
        selectedText: missesSelection ? '' : selectedText,
        canPaste: isEditableTarget(event.target),
        returnFocusTo: rootRef.current?.ownerDocument.activeElement ?? null,
        image: readNativeChatCopyImage(event.target),
        annotateImage: readNativeChatImageAnnotate(event.target),
        target: readNativeChatContextMenuTarget(event.target, {
          root: rootRef.current,
          composer: composerRef.current,
          messageList: messageListRef?.current ?? null,
          linkContext: fileLinkContext
        })
      })
    },
    [composerRef, enabled, fileLinkContext, messageListRef, rootRef, shownChat]
  )

  const setOpen = useCallback((open: boolean) => {
    if (!open && Date.now() - menuOpenedAtRef.current < 100) {
      return
    }
    setState((prev) => ({ ...prev, open }))
  }, [])

  // The message box refuses focus while this menu is open.
  const closeBeforeFocus = () => flushSync(() => setState((prev) => ({ ...prev, open: false })))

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
        <DropdownMenuPointAnchor {...state.point} />
        <DropdownMenuContent
          // A swapped-out chat's menu goes at once rather than fading out over the next chat.
          key={shownChat}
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
                    annotateImage: undefined,
                    target: noNativeChatContextMenuTarget,
                    returnFocusTo: null
                  }
            )
          }}
        >
          {annotateImage ? (
            <DropdownMenuItem
              onSelect={() => {
                if (!annotateImage()) {
                  toast.error(
                    t(
                      'components.native-chat.notes.annotateUnavailable',
                      'Notes can’t be drawn on this image.'
                    )
                  )
                }
              }}
            >
              <MessageSquare />
              {t('components.native-chat.notes.annotate', 'Annotate')}
            </DropdownMenuItem>
          ) : null}
          {image ? (
            <DropdownMenuItem onSelect={() => void copyNativeChatImage(image)}>
              <ImageIcon />
              {t('components.native-chat.composer.copyImage', 'Copy image')}
            </DropdownMenuItem>
          ) : null}
          {hasSelection ? <NativeChatSelectionCopyMenuItem text={state.selectedText} /> : null}
          <NativeChatContextMenuTargetItems
            target={target}
            onQuote={(text) => {
              closeBeforeFocus()
              composerRef.current?.appendText(formatNativeChatQuote(text))
            }}
            onReply={(replyTo) => {
              closeBeforeFocus()
              startNativeChatReply(replyTo.from, replyTo.source)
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
          <NativeChatHandOffMenuItem handOff={handOff} onPaneHandOff={actions.onHandOff} />
          {standaloneMenu.sessionItems}
          {showTerminalPaneActions ? (
            <>
              {onSwitchToTerminal ? (
                <DropdownMenuItem onSelect={onSwitchToTerminal}>
                  <SquareTerminal />
                  {t(
                    'components.tab.bar.SortableTabContextMenu.switchToTerminalView',
                    'Continue in Terminal'
                  )}
                  {shortcutLabel ? (
                    <DropdownMenuShortcut>{shortcutLabel}</DropdownMenuShortcut>
                  ) : null}
                </DropdownMenuItem>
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
              <NativeChatCopyOrcaSessionIdMenuItem
                resolveOrcaSessionId={resolveOrcaSessionId}
                icon={<Copy />}
              />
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
  return node !== null && root.contains(node)
}
