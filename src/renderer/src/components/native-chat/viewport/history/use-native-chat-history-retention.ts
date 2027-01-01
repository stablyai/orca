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
    mode: 'initial' | 'browsing' | 'resumed' | 'live'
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
  const question = useRef<{ release: ((keepLoaded?: boolean) => void) | null } | null>(null)
  useNativeChatPaneLifetimeEffect(
    useMemo(
      () =>
        recomputeOn([retainHistory, sourceKey], () => () => () => {
          const held = release.current
          release.current = null
          if (held) {
            held(true)
          }
          question.current?.release?.(true)
          question.current = null
        }),
      [retainHistory, sourceKey]
    )
  )
  const leaveEnd = useCallback(() => {
    if (question.current) {
      return
    }
    cancelTrim()
    transition('browsing')
    if (release.current == null) {
      release.current = retainHistory?.() ?? null
    }
  }, [retainHistory, cancelTrim, transition])
  const beginQuestion = useCallback(() => {
    question.current?.release?.(true)
    const lease = { release: retainHistory?.() ?? null }
    question.current = lease
    return (landed: boolean): void => {
      if (question.current !== lease) {
        return
      }
      question.current = null
      if (landed && release.current === null) {
        release.current = lease.release
      } else {
        lease.release?.(true)
      }
      if (landed) {
        transition('browsing')
      }
    }
  }, [retainHistory, transition])
  /** A turn toggle brought back the end: stop auto-loading, but hold loaded rows until the reader's own return or send. */
  const resumeLive = useCallback(() => transition('resumed'), [transition])
  const returnToEnd = useCallback(
    (reason?: 'send') => {
      const current = intent.current
      const browsed = current.mode === 'browsing' || current.mode === 'resumed'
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
  const browsing = history.sourceKey === sourceKey && history.mode === 'browsing'
  return {
    leaveEnd,
    beginQuestion,
    resumeLive,
    returnToEnd,
    askForOlder,
    selecting,
    /** What automatic paging still waits for. */
    autoLoadCatchUp: askedSource === sourceKey ? null : catchUp,
    browsing,
    reading: selecting || browsing,
    autoLoadHistory:
      history.sourceKey === sourceKey && history.mode !== 'initial'
        ? history.mode === 'browsing'
        : initialHistoryAutoLoad
  }
}
