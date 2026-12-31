import { useNativeChatPaneLifetimeEffect } from '../../pane/ownership/native-chat-pane-lifetime'
import { useNativeChatSelectedHistory } from './use-native-chat-selected-history'
import { recomputeOn } from '@/lib/recompute-on'
import { useCallback, useMemo, useRef, useState } from 'react'
import type { NativeChatCatchUp } from './native-chat-catch-up'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'

/** Scroll intent holds the source's history, including while this mounted view is hidden. */
export function useNativeChatHistoryRetention({
  retainHistory,
  trimHistory,
  root,
  sourceKey,
  isVisible = true,
  catchUp = null,
  initialHistoryAutoLoad = true
}: {
  root: React.RefObject<HTMLElement | null>
  sourceKey: string
  isVisible?: boolean
  catchUp?: NativeChatCatchUp
} & Pick<NativeChatLiveSession, 'retainHistory' | 'trimHistory' | 'initialHistoryAutoLoad'>) {
  const { protectSelection, deferTrim, cancelTrim, selecting } = useNativeChatSelectedHistory({
    root,
    retainHistory,
    trimHistory,
    sourceKey,
    isVisible
  })
  const [history, setHistory] = useState<{
    sourceKey: string
    mode: 'initial' | 'browsing' | 'paging' | 'resumed' | 'live'
  }>({ sourceKey, mode: 'initial' })
  const intent = useRef(history)
  // Scrolling up during this catch-up asks for older rows; a position kept from before it does not.
  const [askedSource, setAskedSource] = useState<string | null>(null)
  if (askedSource !== null && (askedSource !== sourceKey || !isVisible || catchUp === null)) {
    setAskedSource(null)
  }
  const askForOlder = useCallback(() => {
    if (catchUp !== null) {
      setAskedSource(sourceKey)
    }
  }, [catchUp, sourceKey])
  const transition = useCallback(
    (mode: typeof history.mode) => {
      const current = intent.current
      if (current.sourceKey === sourceKey && current.mode === mode) {
        return
      }
      const next = { sourceKey, mode }
      intent.current = next
      setHistory(next)
    },
    [sourceKey]
  )
  const release = useRef<((keepLoaded?: boolean) => void) | null>(null)
  useNativeChatPaneLifetimeEffect(
    useMemo(
      () =>
        recomputeOn([retainHistory, sourceKey], () => () => () => {
          const held = release.current
          release.current = null
          if (held) {
            held(true)
          }
        }),
      [retainHistory, sourceKey]
    )
  )
  const retain = useCallback(
    (mode: 'browsing' | 'paging') => {
      cancelTrim()
      if (
        mode === 'paging' ||
        intent.current.sourceKey !== sourceKey ||
        intent.current.mode !== 'paging'
      ) {
        transition(mode)
      }
      if (release.current == null) {
        release.current = retainHistory?.() ?? null
      }
    },
    [retainHistory, cancelTrim, sourceKey, transition]
  )
  const leaveEnd = useCallback(() => retain('browsing'), [retain])
  const pageOlder = useCallback(() => {
    retain('paging')
    askForOlder()
  }, [retain, askForOlder])
  /** A turn toggle brought back the end: stop auto-loading, but hold loaded rows until the reader's own return or send. */
  const resumeLive = useCallback(() => transition('resumed'), [transition])
  const returnToEnd = useCallback(
    (reason?: 'send') => {
      const current = intent.current
      const browsed = current.mode !== 'initial' && current.mode !== 'live'
      if (reason === 'send' && (current.sourceKey !== sourceKey || !browsed)) {
        return
      }
      transition('live')
      const selected = protectSelection()
      const held = release.current
      release.current = null
      if (held) {
        held()
      }
      if (retainHistory || !selected) {
        trimHistory?.()
      }
      if (selected) {
        deferTrim()
      }
    },
    [retainHistory, trimHistory, protectSelection, deferTrim, sourceKey, transition]
  )
  const mode = history.sourceKey === sourceKey ? history.mode : 'initial'
  const pagingOlder = mode === 'paging'
  const browsing = mode === 'browsing' || pagingOlder
  return {
    leaveEnd,
    pageOlder,
    resumeLive,
    returnToEnd,
    askForOlder,
    selecting,
    /** What automatic paging still waits for. */
    autoLoadCatchUp: askedSource === sourceKey ? null : catchUp,
    browsing,
    pagingOlder,
    reading: selecting || browsing,
    autoLoadHistory: mode !== 'initial' ? browsing : initialHistoryAutoLoad
  }
}
