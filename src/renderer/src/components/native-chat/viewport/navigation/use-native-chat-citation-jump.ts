import { useEffect, useLayoutEffect, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  nativeChatCitationBlocks,
  resolveNativeChatCitationBlocks,
  type NativeChatCitation
} from '../../../../../../shared/native-chat/input/quotes/native-chat-citation'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  consumeNativeChatCitationTarget,
  holdNativeChatCitationTarget,
  releaseNativeChatCitationTarget,
  useNativeChatCitationTarget,
  type NativeChatCitationTarget
} from './native-chat-citation-target'
import type { useNativeChatNavigation } from './use-native-chat-transcript-navigation'

const LANDED_MS = 1500
const LANDING_FRAMES = 60
/** A gesture that hands the transcript back to the reader while a landing still waits. */
const READER_INPUT_EVENTS = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const

/** Each passage's pending highlight removal, so jumping to it again gives the new highlight its full time. */
const landedTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>()
/** Each chat's latest landing; an older one still waiting for its passage must not land after it. */
const latestLanding = new WeakMap<Element, number>()
let landingSequence = 0

/** Cancel the landing the moment the reader scrolls, touches, clicks or types. */
function watchReaderInput(root: Element, cancel: () => void): () => void {
  const view = root.ownerDocument
  const onInput = (): void => cancel()
  for (const event of READER_INPUT_EVENTS) {
    view.addEventListener(event, onInput, { capture: true, passive: true })
  }
  return () => {
    for (const event of READER_INPUT_EVENTS) {
      view.removeEventListener(event, onInput, { capture: true })
    }
  }
}

/** Once the quoted passage is drawn: light it for a moment and, from the keyboard, move focus to
 *  it. A passage the message no longer shows as one lights the whole message instead. */
function landNativeChatCitation(
  root: Element,
  citation: NativeChatCitation,
  focus: boolean,
  align: (element: HTMLElement) => void,
  /** The transcript's own jump to the message is still placing it; landing first would be undone. */
  placing: () => boolean,
  request: number,
  /** The chat this landing belongs to is still shown. */
  alive: () => boolean
): void {
  let stopWatching: (() => void) | null = null
  const settle = (): void => {
    stopWatching?.()
    stopWatching = null
  }
  const step = (frame: number): void => {
    if (latestLanding.get(root) !== request || !alive()) {
      settle()
      return
    }
    const source = root.querySelector<HTMLElement>(
      `[data-native-chat-quote-source-message-id="${CSS.escape(citation.messageId)}"]`
    )
    // The jump's rail request is queued state: wait a frame for it to commit, or the passage is
    // aligned before the rail lands the message row over it.
    if (frame === 0 || ((!source || placing()) && frame < LANDING_FRAMES)) {
      stopWatching ??= watchReaderInput(root, () => latestLanding.delete(root))
      requestAnimationFrame(() => step(frame + 1))
      return
    }
    settle()
    if (!source) {
      return
    }
    const passage = resolveNativeChatCitationBlocks(
      nativeChatCitationBlocks(source),
      citation.anchor
    )
    for (const stale of root.querySelectorAll('[data-native-chat-citation-landed]')) {
      clearTimeout(landedTimers.get(stale))
      stale.removeAttribute('data-native-chat-citation-landed')
    }
    for (const element of passage ?? [source]) {
      element.setAttribute('data-native-chat-citation-landed', passage ? '' : 'message')
      landedTimers.set(
        element,
        setTimeout(() => element.removeAttribute('data-native-chat-citation-landed'), LANDED_MS)
      )
    }
    const first = (passage ?? [source])[0]!
    align(first)
    if (focus) {
      if (!first.hasAttribute('tabindex')) {
        first.tabIndex = -1
      }
      first.focus({ preventScroll: true })
    }
  }
  step(0)
}

/** The turn the message belongs to, or undefined when the drawn rows do not hold it. */
function turnKeyOf(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  messageId: string
): string | undefined {
  const index = rows.findIndex((message) => message.id === messageId)
  return index === -1 ? undefined : turnKeys[index]
}

/** The list's own view, with the drawn rows and the turn each belongs to. */
type NativeChatCitationJumpView = Parameters<typeof useNativeChatNavigation>[0] & {
  rows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  expandedTurnKeys: ReadonlySet<string>
  expandTurn: (turnKey: string) => void
  /** Opens a subagent's sheet in this pane; the sheet's own list then lands a quote from its rows. */
  openSubagent?: (agentId: string | null) => void
}

/** Opens the passage a quote came from once this chat is shown and read, in whichever chat holds
 *  it: its turn is unfolded first, then the jump lands and the passage lights. */
export function useNativeChatCitationJump(
  navigation: Pick<
    ReturnType<typeof useNativeChatNavigation>,
    'startHistoryJump' | 'beginNavigation' | 'releaseHistory' | 'returnToLive'
  >,
  view: NativeChatCitationJumpView
): void {
  const {
    isVisible,
    session,
    request,
    subagentId,
    rows,
    turnKeys,
    expandedTurnKeys,
    expandTurn,
    openSubagent,
    scrollToBottom,
    scrollRef,
    scrollMessageToTop
  } = view
  const { sessionId, readPhase } = session
  const { startHistoryJump, beginNavigation, releaseHistory, returnToLive } = navigation
  const target = useNativeChatCitationTarget((state) =>
    isVisible &&
    readPhase === 'ready' &&
    state.target?.citation.sessionId === sessionId &&
    // A subagent's sheet shows the same session; only the rows the quote came from may claim it.
    (state.target.citation.subagentId ?? null) === subagentId
      ? state.target
      : null
  )
  const sheetTarget = useNativeChatCitationTarget((state) =>
    isVisible &&
    readPhase === 'ready' &&
    subagentId === null &&
    openSubagent !== undefined &&
    state.target?.citation.sessionId === sessionId &&
    state.target.citation.subagentId != null
      ? state.target
      : null
  )
  // The sheet that draws a subagent's rows is closed: the conversation's own list opens it, and
  // the sheet's list, which draws those rows, claims the jump from there.
  useEffect(() => {
    if (sheetTarget) {
      openSubagent?.(sheetTarget.citation.subagentId ?? null)
    }
  }, [openSubagent, sheetTarget])
  const jumped = useRef<NativeChatCitationTarget | null>(null)
  const viewGeneration = useRef(0)
  // A landing still waiting when its chat goes away must not land on a transcript nobody shows.
  useEffect(
    () => () => {
      viewGeneration.current += 1
    },
    []
  )
  const railJumpActive = request.railJump !== null
  const placing = useRef(railJumpActive)
  useLayoutEffect(() => {
    placing.current = railJumpActive
  }, [railJumpActive])
  // Open the turn the quote comes from before the jump looks for its row.
  useLayoutEffect(() => {
    if (!target) {
      return
    }
    const turnKey = turnKeyOf(rows, turnKeys, target.citation.messageId)
    if (turnKey !== undefined && !expandedTurnKeys.has(turnKey)) {
      expandTurn(turnKey)
    }
  }, [target, rows, turnKeys, expandedTurnKeys, expandTurn])
  useEffect(() => {
    if (!target) {
      jumped.current = null
      return
    }
    if (jumped.current !== target) {
      const turnKey = turnKeyOf(rows, turnKeys, target.citation.messageId)
      if (turnKey !== undefined && !expandedTurnKeys.has(turnKey)) {
        return
      }
      jumped.current = target
      beginNavigation()
      // A chat reading an older window holds no row for a newer message; the rail goes live first too.
      if (!rows.some((message) => message.id === target.citation.messageId)) {
        returnToLive?.()
      }
      startHistoryJump({ kind: 'item', id: target.citation.messageId }, (result) => {
        if (useNativeChatCitationTarget.getState().target !== target) {
          return
        }
        consumeNativeChatCitationTarget(target)
        const root = scrollRef.current?.closest('[data-native-chat-root]')
        if (result === 'landed' && root) {
          landingSequence += 1
          latestLanding.set(root, landingSequence)
          const generation = viewGeneration.current
          landNativeChatCitation(
            root,
            target.citation,
            target.focus,
            (element) => scrollMessageToTop(element, 'start'),
            () => placing.current,
            landingSequence,
            () => viewGeneration.current === generation
          )
          return
        }
        if (result === 'aborted' || result === 'superseded') {
          return
        }
        releaseHistory()
        scrollToBottom()
        toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
      })
    }
    // Loading the chat's history can outlast the wait for a chat to pick the jump up.
    holdNativeChatCitationTarget(target)
    return () => releaseNativeChatCitationTarget(target)
  }, [
    target,
    rows,
    turnKeys,
    expandedTurnKeys,
    startHistoryJump,
    beginNavigation,
    releaseHistory,
    returnToLive,
    scrollToBottom,
    scrollRef,
    scrollMessageToTop
  ])
}
