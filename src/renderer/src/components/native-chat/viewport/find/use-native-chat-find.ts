import { NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE } from '@/lib/agent-session/navigation/native-chat-open-subagent'
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject
} from 'react'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStore } from '../../../../store/index'
import {
  NativeChatViewTabContext,
  useNativeChatViewState
} from '../../pane/ownership/native-chat-view-memory'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import type { NativeChatMessageListHandle } from '../../messages/actions/use-native-chat-reveal-latest'
import { focusNativeChatPromptCard } from '@/lib/text-input/focus/use-native-chat-prompt-card-focus'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isNativeChatCodeRunTerminalTarget } from '../../markdown/code/native-chat-code-run-terminal-target'

// Keep open state/query with the retained chat so reopen preserves its last search.
export type NativeChatFind = {
  isOpen: boolean
  query: string
  setQuery: (query: string) => void
  close: () => void
  /** Opens the bar, or refocuses it when open; absent where the chat's find does not run. */
  open: ((returnFocusTo?: Element | null) => void) | undefined
  /** For the chat root's onKeyDownCapture: an Escape while open closes the bar. */
  onKeyDownCapture: (event: ReactKeyboardEvent) => void
  rootRef: RefObject<HTMLDivElement | null>
  barRef: RefObject<HTMLDivElement | null>
  inputRef: RefObject<HTMLInputElement | null>
  /** Whether the bar now mounting was opened here, so takes focus; a bar restored with its chat leaves focus be. */
  takeOpenFocus: () => boolean
  /** An explicitly opened host-backed Find can seek its first hit. */
  isOpenedHere?: () => boolean
  /** Brings a match into the transcript's view, clear of the bar, as a reader step would. */
  revealMatch: (match: Range) => void
  /** Brings a loaded message's row into the drawn window, so its matches can be stepped to. */
  revealRow: NativeChatMessageListHandle['revealFindRow']
}

function ownsEscape(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    isEditableTarget(target) &&
    target.getAttribute('aria-expanded') === 'true'
  )
}

function focusInput(input: HTMLInputElement): void {
  input.focus()
  input.select()
}

export function useNativeChatFind(
  enabled: boolean,
  rootRef: RefObject<HTMLDivElement | null>,
  composerRef: RefObject<Pick<NativeChatComposerHandle, 'focus'> | null>,
  messageListRef: RefObject<
    | (Pick<NativeChatMessageListHandle, 'revealFindMatch'> &
        Partial<Pick<NativeChatMessageListHandle, 'revealFindRow'>>)
    | null
  >,
  scopeKey?: string
): NativeChatFind {
  const tab = useContext(NativeChatViewTabContext)
  const key = scopeKey ?? tab?.tabId
  const conversation = tab?.conversation
  const focusOwner = useMemo(() => ({ key, conversation }), [key, conversation])
  // Kept with the chat tab: a released view returns with Find open on the same query.
  const [isOpen, setIsOpen] = useNativeChatViewState('find-open', false)
  const [query, setQuery] = useNativeChatViewState('find-query', '')
  const barRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const focusBeforeOpenRef = useRef<HTMLElement | null>(null)
  const foldBeforeOpenRef = useRef<string | undefined>(undefined)
  const restoreFocusFrame = useRef(0)
  const openedHereRef = useRef<typeof focusOwner | null>(null)
  useLayoutEffect(() => {
    focusBeforeOpenRef.current = null
    foldBeforeOpenRef.current = undefined
    openedHereRef.current = null
    return () => cancelAnimationFrame(restoreFocusFrame.current)
  }, [focusOwner])
  const isOpenedHere = useCallback(() => openedHereRef.current === focusOwner, [focusOwner])
  const takeOpenFocus = useCallback(() => {
    const opened = isOpenedHere()
    openedHereRef.current = null
    return opened
  }, [isOpenedHere])

  const close = useCallback(() => {
    const root = rootRef.current
    const active = root?.ownerDocument.activeElement ?? null
    // Focus the user moved elsewhere stays there; only focus the bar held goes back.
    const focusInBar =
      active === null || active === root?.ownerDocument.body || barRef.current?.contains(active)
    setIsOpen(false)
    if (!focusInBar || !root) {
      return
    }
    const previous = focusBeforeOpenRef.current
    focusBeforeOpenRef.current = null
    const foldKey = foldBeforeOpenRef.current
    foldBeforeOpenRef.current = undefined
    const usable =
      previous?.isConnected && root.contains(previous) && !previous.closest('[hidden], [inert]')
        ? previous
        : null
    // Restore an eligible prompt card, including one arriving during find, unless returning to a control inside it.
    if (focusNativeChatPromptCard(root, usable)) {
      return
    }
    if (usable) {
      usable.focus({ preventScroll: true })
      return
    }
    if (foldKey) {
      restoreFocusFrame.current = requestAnimationFrame(() => {
        const active = root.ownerDocument.activeElement
        if (
          !root.isConnected ||
          (active && active !== root.ownerDocument.body && active !== root)
        ) {
          return
        }
        const toggle = root.querySelector<HTMLElement>(
          `[data-native-chat-row-key="${CSS.escape(foldKey)}"] [data-native-chat-bot-fold-toggle]`
        )
        if (toggle) {
          toggle.focus({ preventScroll: true })
        } else if (!composerRef.current?.focus()) {
          root.focus({ preventScroll: true })
        }
      })
      return
    }
    if (!composerRef.current?.focus()) {
      root.focus({ preventScroll: true })
    }
  }, [composerRef, rootRef, setIsOpen])

  const open = useCallback(
    (returnFocusTo = rootRef.current?.ownerDocument.activeElement) => {
      cancelAnimationFrame(restoreFocusFrame.current)
      // A mounted input means the bar is open: refocus it, keeping the current match.
      if (inputRef.current) {
        focusInput(inputRef.current)
        return
      }
      focusBeforeOpenRef.current = returnFocusTo instanceof HTMLElement ? returnFocusTo : null
      foldBeforeOpenRef.current = returnFocusTo?.matches('[data-native-chat-bot-fold-toggle]')
        ? returnFocusTo.closest<HTMLElement>('[data-native-chat-row-key]')?.dataset.nativeChatRowKey
        : undefined
      openedHereRef.current = focusOwner
      setIsOpen(true)
    },
    [focusOwner, rootRef, setIsOpen]
  )

  useEffect(() => {
    // Out of scope in the web client: the browser's own find keeps Mod+F there.
    if (!enabled || isWebClientLocation()) {
      return
    }
    const platform = getShortcutPlatform()
    const onKeyDown = (e: KeyboardEvent): void => {
      const root = rootRef.current
      // A Play run's terminal keeps its own Mod+F.
      if (
        e.defaultPrevented ||
        !root ||
        !(e.target instanceof Element) ||
        !root.contains(e.target) ||
        e.target.closest('[data-native-chat-code-run-terminal]')
      ) {
        return
      }
      if (!keybindingMatchesAction('chat.find', e, platform, useAppStore.getState().keybindings)) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      // A subagent sheet covers the conversation this would search.
      if (!e.repeat && !root.querySelector(`[${NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE}]`)) {
        open()
      }
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [enabled, open, rootRef])

  // Root capture precedes composer interruption; document-level layers still claim Escape before find.
  const onKeyDownCapture = useCallback(
    (event: ReactKeyboardEvent) => {
      if (
        !isOpen ||
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.nativeEvent.isComposing ||
        event.keyCode === 229 ||
        // Under a subagent sheet the bar is out of reach; Esc belongs to the sheet.
        rootRef.current?.querySelector(`[${NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE}]`) ||
        ownsEscape(event.target) ||
        // The run's terminal gets its own Escape (a prompt's cancel), even with Find open.
        isNativeChatCodeRunTerminalTarget(event.target)
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      close()
    },
    [close, isOpen, rootRef]
  )

  const revealMatch = useCallback(
    (match: Range) =>
      messageListRef.current?.revealFindMatch(
        match,
        barRef.current?.getBoundingClientRect() ?? null
      ),
    [messageListRef]
  )
  const revealRow = useCallback(
    (messageId: string, onFailed?: () => void) => {
      const list = messageListRef.current
      if (list?.revealFindRow) {
        list.revealFindRow(messageId, onFailed)
      } else {
        onFailed?.()
      }
    },
    [messageListRef]
  )

  return {
    isOpen,
    query,
    setQuery,
    close,
    open: isWebClientLocation() ? undefined : open,
    onKeyDownCapture,
    rootRef,
    barRef,
    inputRef,
    takeOpenFocus,
    isOpenedHere,
    revealMatch,
    revealRow
  }
}
