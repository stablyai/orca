import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { createPortal } from 'react-dom'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { focusNativeChatPromptCard } from '@/lib/text-input/focus/use-native-chat-prompt-card-focus'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE,
  closeNativeChatSubagentOnEscape,
  resetNativeChatSubagentForSession,
  setNativeChatSubagentPresentation,
  takeNativeChatSubagentPromptFocus,
  useNativeChatOpenSubagent,
  useNativeChatSubagentPresentationOverride,
  type SubagentDetailPresentationMode
} from '@/lib/agent-session/navigation/native-chat-open-subagent'
import { NativeChatComposerTrayProvider } from '../composer/tray/NativeChatComposerTrayStack'
import { NativeChatInSubagentSheet } from './native-chat-subagent-sheet-context'
import { trapNativeChatSubagentSheetTab } from './native-chat-subagent-sheet-tab'
import {
  MIN_BESIDE_CONTAINER_WIDTH_PX,
  canShowSubagentBeside,
  clampSubagentBesideWidthPx,
  parseSubagentDetailPresentationPreference,
  readSubagentBesideWidthPx,
  resolveSubagentDetailPresentation,
  writeSubagentBesideWidthPx
} from './subagent-detail-layout'

type NativeChatSubagentSheetHostValue = {
  paneKey: string
  element: HTMLElement | null
  /** The subagent surface reports itself mounted; sheet mode makes the main pane inert. */
  setShown: (shown: boolean) => void
  /** Inside a mounted sheet or side pane, where the open subagent's own waiting prompt draws. */
  promptSlot: HTMLElement | null
  setPromptSlot: (element: HTMLElement | null) => void
  /** Effective presentation mode (`sheet` on narrow panes or by default, `beside` when docked). */
  presentation: SubagentDetailPresentationMode
  /** Whether the chat container is wide enough for side-by-side presentation. */
  canShowBeside: boolean
  /** Override this chat pane's presentation mode for the current session. */
  setPresentation: (mode: SubagentDetailPresentationMode) => void
  /** Measured width of the outer chat container, used to clamp side-pane resizing. */
  containerWidthPx: number | null
  /** Clamped side-pane width in pixels when open beside chat. */
  besideWidthPx: number
  /** Commit a drag or keyboard resized side-pane width. */
  commitBesideWidthPx: (widthPx: number) => void
  /** The open subagent's Stop, while it can be stopped. */
  stop?: React.ReactNode
  /** Which agent's prompt waits on the person: undefined none, null the main agent. */
  waiting?: string | null
}

/** Where a chat pane's sheet portals to, above the pane's content, and what its header offers. */
export const NativeChatSubagentSheetHost = createContext<NativeChatSubagentSheetHostValue | null>(
  null
)

/** A prompt the open subagent is waiting on draws in its sheet; any other stays where it is. */
export function NativeChatSubagentSheetPromptSlot({
  agentId,
  children
}: {
  /** The prompt's agent; undefined for the main agent. */
  agentId: string | undefined
  children: React.ReactNode
}): React.ReactNode {
  const host = useContext(NativeChatSubagentSheetHost)
  const openId = useNativeChatOpenSubagent(host?.paneKey ?? '')?.agentId
  const slot = host?.promptSlot ?? null
  const paneKey = host?.paneKey
  const inSheet = slot !== null && agentId !== undefined && agentId === openId
  // One portal box for the card's whole life: moving the box, not the card, keeps a half-typed answer.
  const [box] = useState(() => {
    const element = document.createElement('div')
    element.className = 'contents'
    return element
  })
  const anchorRef = useRef<HTMLDivElement | null>(null)
  // Placed as the anchor mounts, before the card's own layout effects ask for focus.
  const placeAtAnchor = useCallback(
    (anchor: HTMLDivElement | null) => {
      anchorRef.current = anchor
      if (anchor && box.parentNode === null) {
        anchor.appendChild(box)
      }
    },
    [box]
  )
  useLayoutEffect(() => {
    const target = inSheet ? slot : anchorRef.current
    if (!target || box.parentNode === target) {
      return
    }
    const sheet = box.parentElement?.closest<HTMLElement>(
      `[${NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE}]`
    )
    const hadFocus = box.contains(document.activeElement)
    target.appendChild(box)
    // A Show that swapped the sheet to this prompt's subagent: the card takes focus as it arrives,
    // since its own focus effect ran when it mounted under the conversation.
    if (inSheet && agentId && paneKey && takeNativeChatSubagentPromptFocus(paneKey, agentId)) {
      focusNativeChatPromptCard(box, null)
      return
    }
    // Leaving a sheet that stays open (Esc up a level) takes the card's focus with it; the sheet keeps it.
    if (hadFocus && sheet?.isConnected && !sheet.contains(box)) {
      sheet.focus({ preventScroll: true })
    }
  }, [agentId, box, inSheet, paneKey, slot])
  useLayoutEffect(() => () => box.remove(), [box])
  return (
    <>
      <div ref={placeAtAnchor} className="contents" />
      {createPortal(
        <NativeChatInSubagentSheet value={inSheet}>
          <div
            className="contents"
            onKeyDown={(event) => {
              const sheet = slot?.closest<HTMLElement>('[role="dialog"]')
              if (inSheet && sheet) {
                trapNativeChatSubagentSheetTab(event, sheet)
              }
            }}
            onKeyDownCapture={(event) => {
              if (
                !inSheet ||
                paneKey === undefined ||
                event.key !== 'Escape' ||
                isImeOwnedKeyboardEvent(event)
              ) {
                return
              }
              // A card's own Esc cancels or folds its prompt; in the sheet Esc only goes up or closes,
              // from its answer field too, which keeps a half-typed answer.
              event.stopPropagation()
              closeNativeChatSubagentOnEscape(event, paneKey, true)
            }}
          >
            {children}
          </div>
        </NativeChatInSubagentSheet>,
        box
      )}
    </>
  )
}

/** Wraps a chat pane's content: a subagent view portals over it as a sheet or beside it on wide panes. */
export function NativeChatSubagentSheetLayer({
  paneKey,
  sessionKey,
  stop,
  waiting,
  children
}: Pick<NativeChatSubagentSheetHostValue, 'paneKey' | 'stop' | 'waiting'> & {
  /** Changes when the pane switches sessions, which closes the sheet; null while not yet known. */
  sessionKey: string | null
  children: React.ReactNode
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const [promptSlot, setPromptSlot] = useState<HTMLElement | null>(null)
  const [shown, setShown] = useState(false)
  const [containerWidthPx, setContainerWidthPx] = useState<number | null>(null)
  const [desiredBesideWidthPx, setDesiredBesideWidthPx] = useState(() =>
    readSubagentBesideWidthPx(typeof localStorage === 'undefined' ? null : localStorage)
  )
  const preferredMode = useAppStoreKey('settings', (settings) =>
    parseSubagentDetailPresentationPreference(settings?.nativeChatSubagentBesideByDefault)
  )
  const sessionOverrideMode = useNativeChatSubagentPresentationOverride(paneKey)

  useLayoutEffect(() => {
    const node = containerRef.current
    if (!node) {
      return undefined
    }
    const updateWidth = (): void => {
      const rectWidth = node.getBoundingClientRect().width
      const measured = rectWidth > 0 ? rectWidth : node.clientWidth
      if (!Number.isFinite(measured) || measured <= 0) {
        return
      }
      const rounded = Math.round(measured)
      setContainerWidthPx((previous) => (previous === rounded ? previous : rounded))
    }
    updateWidth()
    if (typeof ResizeObserver === 'undefined') {
      return undefined
    }
    const observer = new ResizeObserver(updateWidth)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const canShowBeside = canShowSubagentBeside(containerWidthPx)
  const presentation = resolveSubagentDetailPresentation({
    preferredMode,
    sessionOverrideMode,
    containerWidthPx
  })
  const besideWidthPx = clampSubagentBesideWidthPx(
    desiredBesideWidthPx,
    containerWidthPx ?? MIN_BESIDE_CONTAINER_WIDTH_PX
  )
  const setPresentation = useCallback(
    (mode: SubagentDetailPresentationMode) => setNativeChatSubagentPresentation(paneKey, mode),
    [paneKey]
  )
  const commitBesideWidthPx = useCallback((widthPx: number) => {
    setDesiredBesideWidthPx(widthPx)
    writeSubagentBesideWidthPx(typeof localStorage === 'undefined' ? null : localStorage, widthPx)
  }, [])

  const host = useMemo<NativeChatSubagentSheetHostValue>(
    () => ({
      paneKey,
      element,
      setShown,
      promptSlot,
      setPromptSlot,
      presentation,
      canShowBeside,
      setPresentation,
      containerWidthPx,
      besideWidthPx,
      commitBesideWidthPx,
      stop,
      waiting
    }),
    [
      besideWidthPx,
      canShowBeside,
      commitBesideWidthPx,
      containerWidthPx,
      element,
      paneKey,
      presentation,
      promptSlot,
      setPresentation,
      stop,
      waiting
    ]
  )
  const sessionRef = useRef({ paneKey, sessionKey })
  useEffect(() => {
    const previous = sessionRef.current
    if (previous.paneKey !== paneKey) {
      sessionRef.current = { paneKey, sessionKey }
      return
    }
    if (sessionKey === null || previous.sessionKey === sessionKey) {
      return
    }
    if (previous.sessionKey !== null) {
      resetNativeChatSubagentForSession(paneKey)
    }
    sessionRef.current = { paneKey, sessionKey }
  }, [paneKey, sessionKey])

  const mainInert = shown && presentation === 'sheet'
  return (
    <NativeChatSubagentSheetHost value={host}>
      <NativeChatComposerTrayProvider>
        <div
          ref={containerRef}
          className="relative flex min-h-0 w-full flex-1 flex-row overflow-hidden"
        >
          {/* Stable main chat column keeps scroll and composer draft intact across sheet/beside transitions. */}
          <div
            data-native-chat-main-pane=""
            className="relative flex min-h-0 min-w-0 flex-1 flex-col"
            inert={mainInert}
          >
            {children}
          </div>
          <div ref={setElement} className="contents" />
        </div>
      </NativeChatComposerTrayProvider>
    </NativeChatSubagentSheetHost>
  )
}
