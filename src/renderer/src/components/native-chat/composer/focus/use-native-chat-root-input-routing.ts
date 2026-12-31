import { nativeChatComposerDestination } from '@/store/native-chat/mounted-composers/native-chat-composer-destination'
import {
  useCallback,
  useEffect,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject
} from 'react'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { registerDictationInputOwner } from '../../../dictation/dictation-insertion-target'
import { routeNativeChatRootKeyToInput } from './native-chat-root-key-routing'
import {
  isNativeChatRedirectPaused,
  ownsNativeChatKeys,
  shouldFocusNativeChatPaneFromPointerTarget
} from '@/lib/text-input/focus/native-chat-typing-redirect'
import {
  useNativeChatComposerRevealFocus,
  type NativeChatComposerRevealFocusArgs
} from './use-native-chat-composer-reveal-focus'
import { NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE } from '@/lib/agent-session/navigation/native-chat-open-subagent'

// A question card above a message box that stays: once clicked, it gets the keys.
const CARD_TAKES_KEYS_SELECTOR = '[data-native-chat-question-takes-keys]'
const SHEET_SELECTOR = `[${NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE}]`

/** A subagent sheet covers the composer, so typing must not reach it. */
function sheetCoversComposer(root: HTMLElement | null): boolean {
  return root?.querySelector(SHEET_SELECTOR) != null
}

// Floating panels can reveal a chat beside the workspace’s chat.
const revealedChatRoots = new Set<HTMLElement>()

// The chat root focus last entered: the evidence that picks one of several revealed chats.
let lastFocusedChatRoot: HTMLElement | null = null

/** The chat visible in the focused group; with several revealed, the one last focused, if any. */
export function focusedNativeChatRoot(): HTMLElement | 'ambiguous' | null {
  if (revealedChatRoots.size <= 1) {
    return revealedChatRoots.values().next().value ?? null
  }
  return lastFocusedChatRoot && revealedChatRoots.has(lastFocusedChatRoot)
    ? lastFocusedChatRoot
    : 'ambiguous'
}

/** Route revealed-pane typing/dictation to its input when focus is unowned or within that chat. */
export function useNativeChatRootInputRouting(
  args: Omit<NativeChatComposerRevealFocusArgs, 'scheduleFrame'> & {
    questionAnswerInputRef: RefObject<HTMLInputElement | HTMLTextAreaElement | null>
  }
): {
  onPointerDownCapture: (event: ReactPointerEvent) => void
  onKeyDownCapture: (event: ReactKeyboardEvent) => void
} {
  const { tabId, rootRef, composerRef, questionAnswerInputRef } = args
  useNativeChatComposerRevealFocus(args)
  const revealed = args.isVisible && args.isFocusedGroup
  useEffect(() => {
    const root = rootRef.current
    if (!revealed || !root) {
      return
    }
    // Body/cover focus has no input owner; multiple revealed chats make its destination ambiguous.
    const ownsUnfocusedInput = (target: EventTarget | null): boolean =>
      target instanceof Node &&
      target.contains(root) &&
      revealedChatRoots.size === 1 &&
      !isNativeChatRedirectPaused(tabId) &&
      !hasVisibleOverlay({ ignoreDismissed: true })
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.target !== root &&
        ownsUnfocusedInput(event.target) &&
        !sheetCoversComposer(rootRef.current)
      ) {
        routeNativeChatRootKeyToInput(
          event,
          nativeChatComposerDestination(rootRef.current, composerRef.current),
          questionAnswerInputRef.current
        )
      }
    }
    const onFocusIn = (): void => {
      lastFocusedChatRoot = root
    }
    revealedChatRoots.add(root)
    if (root.contains(root.ownerDocument.activeElement)) {
      lastFocusedChatRoot = root
    }
    root.addEventListener('focusin', onFocusIn)
    root.ownerDocument.addEventListener('keydown', onKeyDown)
    const releaseDictation = registerDictationInputOwner(root, {
      focusInput: () =>
        void nativeChatComposerDestination(rootRef.current, composerRef.current)?.focus(),
      ownsOutsideFocus: ownsUnfocusedInput
    })
    return () => {
      revealedChatRoots.delete(root)
      if (lastFocusedChatRoot === root) {
        lastFocusedChatRoot = null
      }
      root.removeEventListener('focusin', onFocusIn)
      root.ownerDocument.removeEventListener('keydown', onKeyDown)
      releaseDictation()
    }
  }, [composerRef, questionAnswerInputRef, revealed, rootRef, tabId])

  const onPointerDownCapture = useCallback(
    (event: ReactPointerEvent) => {
      // Portaled popovers bubble through React too; focusing the root would close them.
      // A press inside the sheet keeps focus in it rather than on the pane behind.
      if (
        !event.defaultPrevented &&
        event.button === 0 &&
        event.target instanceof Node &&
        rootRef.current?.contains(event.target) &&
        shouldFocusNativeChatPaneFromPointerTarget(event.target) &&
        !(event.target instanceof Element && event.target.closest(SHEET_SELECTOR))
      ) {
        rootRef.current?.focus({ preventScroll: true })
      }
    },
    [rootRef]
  )
  const onKeyDownCapture = useCallback(
    (event: ReactKeyboardEvent) => {
      // Portaled menus/dialogs still bubble through React; require a target inside this DOM root.
      if (
        event.target instanceof Node &&
        rootRef.current?.contains(event.target) &&
        !ownsNativeChatKeys(event.target) &&
        !sheetCoversComposer(rootRef.current)
      ) {
        routeNativeChatRootKeyToInput(
          event,
          event.target instanceof Element && event.target.closest(CARD_TAKES_KEYS_SELECTOR)
            ? null
            : nativeChatComposerDestination(rootRef.current, composerRef.current),
          questionAnswerInputRef.current
        )
      }
    },
    [composerRef, questionAnswerInputRef, rootRef]
  )
  return { onPointerDownCapture, onKeyDownCapture }
}
