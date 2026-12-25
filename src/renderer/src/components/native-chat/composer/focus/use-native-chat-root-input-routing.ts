import { nativeChatComposerDestination } from './native-chat-composer-destination'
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
} from './native-chat-typing-redirect'
import {
  useNativeChatComposerRevealFocus,
  type NativeChatComposerRevealFocusArgs
} from './use-native-chat-composer-reveal-focus'
import { NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE } from '../../subagents/native-chat-open-subagent'

const SHEET_SELECTOR = `[${NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE}]`
const COMPOSER_BLOCKED_SELECTOR = `${SHEET_SELECTOR}, [data-native-chat-dictation-inline]`

/** A subagent sheet or inline dictation bar hides the editor, so typing must not reach it. */
function composerInputBlocked(root: HTMLElement | null): boolean {
  return root?.querySelector(COMPOSER_BLOCKED_SELECTOR) != null
}

// Floating panels can reveal a chat beside the workspace’s chat.
const revealedChatRoots = new Set<HTMLElement>()

/** True when `chatRoot` is the sole revealed chat and no modal/popover overlay owns unfocused keys. */
export function ownsUnfocusedNativeChatInput(chatRoot: HTMLElement | null): boolean {
  return (
    chatRoot !== null &&
    revealedChatRoots.size === 1 &&
    revealedChatRoots.has(chatRoot) &&
    !hasVisibleOverlay({ ignoreDismissed: true })
  )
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
        !composerInputBlocked(rootRef.current)
      ) {
        routeNativeChatRootKeyToInput(
          event,
          nativeChatComposerDestination(rootRef.current, composerRef.current),
          questionAnswerInputRef.current
        )
      }
    }
    revealedChatRoots.add(root)
    root.ownerDocument.addEventListener('keydown', onKeyDown)
    const releaseDictation = registerDictationInputOwner(root, {
      focusInput: () =>
        void nativeChatComposerDestination(rootRef.current, composerRef.current)?.focus(),
      ownsOutsideFocus: ownsUnfocusedInput
    })
    return () => {
      revealedChatRoots.delete(root)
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
        !composerInputBlocked(rootRef.current)
      ) {
        routeNativeChatRootKeyToInput(
          event,
          nativeChatComposerDestination(rootRef.current, composerRef.current),
          questionAnswerInputRef.current
        )
      }
    },
    [composerRef, questionAnswerInputRef, rootRef]
  )
  return { onPointerDownCapture, onKeyDownCapture }
}
