import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject
} from 'react'
import { acquireWebviewsDragPassthrough } from '@/lib/browser/guest/webview-drag-passthrough'
import {
  matchesDragPointerEnd,
  matchesDragPointerMove,
  trackIndependentPenContacts,
  type DragPointerSession
} from '@/components/sidebar/worktree-list/drag/drag-pointer-match'
import { releaseInterruptedDraft } from '@/lib/text-input/focus/native-chat-prompt-card-draft-handoff'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { NativeChatSessionHistoryScope } from './native-chat-session-history-scope'
import { formatShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import type { NativeChatMessageListHandle } from './messages/actions/use-native-chat-reveal-latest'
import {
  emptyNativeChatContextMenuActions,
  useNativeChatContextMenu,
  type NativeChatContextMenuActions,
  type UseNativeChatContextMenuArgs
} from './pane/actions/use-native-chat-context-menu'
import { useNativeChatLinkActions } from './links/actions/use-native-chat-link-actions'
import { useNativeChatPasteBridge } from './paste/use-native-chat-paste-bridge'
import { useNativeChatRootInputRouting } from './composer/focus/use-native-chat-root-input-routing'
import { useNativeChatFind } from './viewport/find/use-native-chat-find'
import { useNativeChatFontSize } from './appearance/use-native-chat-font-size'
import { useNativeChatStoreAppearanceStyle } from './appearance/use-native-chat-store-appearance-style'
import {
  matchNativeChatPaneShortcut,
  type NativeChatPaneShortcut
} from './pane/routing/native-chat-pane-shortcut'
import type { NativeChatFileLinkContext } from './links/actions/native-chat-file-link-context'

export type NativeChatSurfaceTranscript = Pick<NativeChatMessageListHandle, 'revealFindMatch'> &
  Partial<
    Pick<NativeChatMessageListHandle, 'messageCopyText' | 'messageReplyBot' | 'revealFindRow'>
  >

/** A screen's own context-menu rows; the surface supplies find, paste, and the transcript targets. */
export type NativeChatSurfaceMenu = Omit<
  UseNativeChatContextMenuArgs,
  | 'rootRef'
  | 'composerRef'
  | 'enabled'
  | 'onFind'
  | 'messageListRef'
  | 'splitShortcutLabels'
  | 'actions'
> & { actions?: Partial<Omit<NativeChatContextMenuActions, 'onPaste'>> }

export type NativeChatSurfaceArgs = {
  tabId: string
  /** Scopes the link popover: it closes when the conversation changes. */
  sessionId: string | null
  isVisible: boolean
  isFocusedGroup: boolean
  composerRef: RefObject<NativeChatComposerHandle | null>
  /** A question card's answer field while it replaces the composer. */
  questionAnswerInputRef?: RefObject<HTMLInputElement | HTMLTextAreaElement | null>
  transcriptRef: RefObject<NativeChatSurfaceTranscript | null>
  fileLinkContext: NativeChatFileLinkContext | null
  composerReady: boolean
  surfaceReady?: boolean
  /** Chat zoom keys apply only while a conversation is drawn. */
  conversationShown: boolean
  menu?: NativeChatSurfaceMenu
  /** Runs a split or equalize shortcut; false leaves the key to the rest of the app. */
  onSplit?: (shortcut: NativeChatPaneShortcut) => boolean
  onPointerDownCapture?: (event: ReactPointerEvent<HTMLDivElement>) => void
  /** Bubbling keys the screen handles after its children, e.g. Esc leaving a subagent view. */
  onKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void
  /** What the composer's `/resume` opens; a conversation's own history by default. */
  sessionHistory?: NativeChatSessionHistoryScope
}

const TEXT_DRAG_THRESHOLD_PX = 3

function useTextDragHold(): (press: ReactPointerEvent<HTMLDivElement>) => void {
  const endActiveDrag = useRef<(() => void) | null>(null)
  useEffect(() => () => endActiveDrag.current?.(), [])
  return useCallback((press) => {
    if (press.button !== 0 || press.pointerType === 'touch') {
      return
    }
    if (press.pointerType === 'pen' && endActiveDrag.current) {
      return
    }
    endActiveDrag.current?.()
    const chat = press.currentTarget
    const page = chat.ownerDocument
    const { body } = page
    const { clientX, clientY, pointerId, pointerType } = press
    const session: DragPointerSession = {
      pointerId,
      pointerType,
      aliasedPointerId: null,
      ignoredPenPointerIds: new Set()
    }
    const drag = new AbortController()
    const { signal } = drag
    const listen = { capture: true, signal }
    const stopTrackingPenContacts = trackIndependentPenContacts(() => session)
    const endDrag = (): void => {
      drag.abort()
      stopTrackingPenContacts()
      endActiveDrag.current = null
    }
    let lastFocus: { node: Node; offset: number } | null = null
    const keepSelectionEndInChat = (): void => {
      const selection = page.getSelection()
      if (!selection?.focusNode || !chat.contains(selection.anchorNode)) {
        return
      }
      if (chat.contains(selection.focusNode)) {
        lastFocus = { node: selection.focusNode, offset: selection.focusOffset }
      } else if (lastFocus && chat.contains(lastFocus.node)) {
        selection.extend(lastFocus.node, lastFocus.offset)
      }
    }
    const endOwnDrag = (event: PointerEvent): void => {
      if (matchesDragPointerEnd(session, event)) {
        endDrag()
        keepSelectionEndInChat()
      }
    }
    let selecting = false
    let holding = false
    const startSelecting = (): void => {
      selecting = true
    }
    const holdSelection = (): void => {
      holding = true
      const releaseWebviews = acquireWebviewsDragPassthrough()
      body.dataset.chatTextDrag = ''
      chat.dataset.chatTextDragSource = ''
      signal.addEventListener('abort', () => {
        releaseWebviews()
        delete body.dataset.chatTextDrag
        delete chat.dataset.chatTextDragSource
      })
    }
    const followDrag = (move: PointerEvent): void => {
      if (!matchesDragPointerMove(session, move)) {
        return
      }
      if (move.buttons === 0) {
        endDrag()
        return
      }
      const distance = Math.hypot(move.clientX - clientX, move.clientY - clientY)
      if (selecting && !holding && distance > TEXT_DRAG_THRESHOLD_PX) {
        holdSelection()
      }
      if (holding && move.target instanceof Node && !chat.contains(move.target)) {
        chat.setPointerCapture(move.pointerId)
      }
    }
    chat.addEventListener('selectstart', startSelecting, listen)
    window.addEventListener('pointermove', followDrag, listen)
    page.addEventListener('selectionchange', keepSelectionEndInChat, listen)
    window.addEventListener('pointerdown', endOwnDrag, listen)
    window.addEventListener('pointerup', endOwnDrag, listen)
    window.addEventListener('pointercancel', endOwnDrag, listen)
    window.addEventListener('lostpointercapture', followDrag, listen)
    window.addEventListener('blur', endDrag, { signal })
    endActiveDrag.current = endDrag
  }, [])
}

/** Everything a chat screen's root owns, identical for every chat: find, links, context menu,
 *  typing and paste into the composer, zoom keys, split keys, and the chat's appearance. */
export function useNativeChatSurface({
  tabId,
  sessionId,
  isVisible,
  isFocusedGroup,
  composerRef,
  questionAnswerInputRef: answerInputRef,
  transcriptRef,
  fileLinkContext,
  composerReady,
  surfaceReady,
  conversationShown,
  menu: { actions: screenActions, ...screenMenu } = {},
  onSplit,
  onPointerDownCapture: screenPointerDownCapture,
  onKeyDown,
  sessionHistory = 'conversation'
}: NativeChatSurfaceArgs) {
  const rootRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const root = rootRef.current
    return () => releaseInterruptedDraft(root)
  }, [tabId, sessionId])
  const noAnswerInputRef = useRef<HTMLInputElement>(null)
  const questionAnswerInputRef = answerInputRef ?? noAnswerInputRef
  const active = isVisible && isFocusedGroup
  const keybindings = useAppStoreKey('keybindings')
  const appearance = useNativeChatStoreAppearanceStyle(undefined, isVisible)
  useNativeChatFontSize(conversationShown && active, rootRef)
  const findKey = JSON.stringify([tabId, sessionId])
  const find = useNativeChatFind(active, rootRef, composerRef, transcriptRef, findKey)
  const { onLinkClick, openFile, linkActionRequest, requestLinkActions, closeLinkActions } =
    useNativeChatLinkActions(fileLinkContext, rootRef, { sessionId, isVisible })
  const rootInput = useNativeChatRootInputRouting({
    tabId,
    rootRef,
    composerRef,
    questionAnswerInputRef,
    isVisible,
    isFocusedGroup,
    composerReady,
    surfaceReady
  })
  const onPaste = useNativeChatPasteBridge({ rootRef, composerRef, questionAnswerInputRef })
  const contextMenu = useNativeChatContextMenu({
    fileLinkContext,
    ...screenMenu,
    rootRef,
    composerRef,
    enabled: isVisible,
    actions: { ...emptyNativeChatContextMenuActions, ...screenActions, onPaste },
    splitShortcutLabels: {
      right: formatShortcutLabel('terminal.splitRight', keybindings),
      down: formatShortcutLabel('terminal.splitDown', keybindings)
    },
    messageListRef: transcriptRef,
    onFind: find.open
  })
  const onSplitKey = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const shortcut =
        onSplit && !event.repeat
          ? matchNativeChatPaneShortcut(event.nativeEvent, getShortcutPlatform(), keybindings)
          : null
      if (shortcut && onSplit?.(shortcut)) {
        event.preventDefault()
        event.stopPropagation()
      }
    },
    [keybindings, onSplit]
  )
  const holdTextDrag = useTextDragHold()
  const rootProps = {
    onPointerDownCapture: (event: ReactPointerEvent<HTMLDivElement>) => {
      holdTextDrag(event)
      contextMenu.onPointerDownCapture(event)
      screenPointerDownCapture?.(event)
      rootInput.onPointerDownCapture(event)
    },
    onKeyDownCapture: (event: ReactKeyboardEvent<HTMLDivElement>) => {
      find.onKeyDownCapture(event)
      onSplitKey(event)
      rootInput.onKeyDownCapture(event)
    },
    onKeyDown,
    onContextMenuCapture: contextMenu.onContextMenuCapture
  }
  return {
    rootRef,
    rootProps,
    appearance,
    find,
    findKey,
    onLinkClick,
    openFile,
    requestLinkActions,
    linkActionRequest,
    closeLinkActions,
    menu: contextMenu.menu,
    sessionHistory
  }
}

export type NativeChatSurfaceState = ReturnType<typeof useNativeChatSurface>
