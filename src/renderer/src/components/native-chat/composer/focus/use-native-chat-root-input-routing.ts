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
import { shouldFocusNativeChatPaneFromPointerTarget } from './native-chat-typing-redirect'
import {
  useNativeChatComposerRevealFocus,
  type NativeChatComposerRevealFocusArgs
} from './use-native-chat-composer-reveal-focus'
import { NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE } from '../../subagents/native-chat-open-subagent'

const SHEET_SELECTOR = `[${NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE}]`
const SCROLLER_SELECTOR = '[data-native-chat-scroll][tabindex]'

/** A subagent sheet covers the composer, so typing must not reach it. */
function sheetCoversComposer(root: HTMLElement | null): boolean {
  return root?.querySelector(SHEET_SELECTOR) != null
}

// Floating panels can reveal a chat beside the workspace’s chat.
const revealedChatRoots = new Set<HTMLElement>()

/** Route revealed-pane typing/dictation to its input when focus is unowned or within that chat. */
export function useNativeChatRootInputRouting(
  args: Omit<NativeChatComposerRevealFocusArgs, 'scheduleFrame'> & {
    questionAnswerInputRef: RefObject<HTMLInputElement | HTMLTextAreaElement | null>
  }
): {
  onPointerDownCapture: (event: ReactPointerEvent) => void
  onKeyDownCapture: (event: ReactKeyboardEvent) => void
} {
  const { rootRef, composerRef, questionAnswerInputRef } = args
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
  }, [composerRef, questionAnswerInputRef, revealed, rootRef])

  const onPointerDownCapture = useCallback(
    (event: ReactPointerEvent) => {
      const root = rootRef.current
      // Portaled popovers bubble through React too; focusing the root would close them.
      // A press inside the sheet keeps focus in it rather than on the pane behind.
      if (
        !event.defaultPrevented &&
        event.button === 0 &&
        event.target instanceof Node &&
        root?.contains(event.target) &&
        shouldFocusNativeChatPaneFromPointerTarget(event.target)
      ) {
        const targetElement =
          event.target instanceof Element ? event.target : event.target.parentElement
        if (targetElement?.closest(SHEET_SELECTOR)) {
          return
        }
        // Focus the scrollable transcript directly so native mousedown does not blur rootRef to refocus it.
        const scroller = targetElement?.closest(SCROLLER_SELECTOR)
        if (scroller instanceof HTMLElement && root.contains(scroller)) {
          if (scroller.ownerDocument.activeElement !== scroller) {
            scroller.focus({ preventScroll: true })
          }
          return
        }
        if (root.ownerDocument.activeElement !== root) {
          root.focus({ preventScroll: true })
        }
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
        !sheetCoversComposer(rootRef.current)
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
