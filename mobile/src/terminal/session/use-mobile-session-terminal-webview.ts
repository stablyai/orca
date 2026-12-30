import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import { useAppActive } from '../../hooks/use-now'
import { onPageLeaving } from '../../mobile-web-shell/bridge/page-lifecycle/page-leaving'
import { pendingSelectionWantsHandle } from '../../session/tabs/pending-session-selection'
import { useEffect, useCallback, useLayoutEffect, useRef } from 'react'
import type { TerminalWebViewHandle } from '../webview/terminal-webview-contract'
import type { TerminalFrame } from '../webview/terminal-webview-messages'
import { noteExplicitTerminalOpen } from './streaming/mobile-terminal-stream-subscribe'
import { useReconcileVisibleTerminalSubscriptions } from './streaming/use-reconcile-visible-terminal-subscriptions'
import { useMobileSessionTerminalInputSenders } from './use-mobile-session-terminal-input-senders'

// A full screen in many colours runs to a few tens of thousands; past this it costs more than it helps.
const MAX_KEPT_SCREEN_CHARS = 64 * 1024

export function useMobileSessionTerminalWebview(
  scope: Pick<
    MobileSessionGroups,
    | 'route'
    | 'connection'
    | 'tabState'
    | 'terminalState'
    | 'terminalPreferences'
    | 'documents'
    | 'connectionRefs'
    | 'panes'
    | 'visiblePanes'
    | 'streams'
    | 'gestureQueues'
    | 'selection'
    | 'liveInput'
    | 'nativeChat'
    | 'subscriptions'
    | 'terminalSubscriber'
    | 'streamDisplay'
    | 'tabApplication'
    | 'tabReconciliation'
    | 'documentReaders'
    | 'keyboardState'
    | 'tabSwitching'
    | 'hostSettings'
  >
) {
  const { markdownDocs, fileDocs } = scope.documents
  const { orphanedMarkdownTabIds, orphanedMarkdownTabIdsRef } = scope.tabApplication
  const {
    terminalGestureInputBucketsRef,
    terminalGestureInputQueuesRef,
    terminalGestureInputInFlightRef
  } = scope.gestureQueues
  const {
    terminalRefs,
    terminalUnsubsRef,
    initializedHandlesRef,
    terminalDiagnosticsRef,
    webReadyHandlesRef
  } = scope.streams
  const { terminalResume, unsubscribeTerminal } = scope.subscriptions
  const { activeHandleRef, pendingSelectionRef, activeSessionTab, activeSessionTabTypeRef } =
    scope.selection
  const { activeHandle } = scope.tabState
  const { terminals } = scope.terminalState
  const {
    setSplitTerminalHandles,
    visibleTerminalHandlesRef,
    getTerminalPaneViewport,
    terminalPaneViewportsRef,
    terminalFrameRef
  } = scope.panes
  const { visibleTerminalHandles } = scope.visiblePanes
  const { terminalTextScale } = scope.terminalPreferences
  const { showNativeChat, showNativeChatRef } = scope.nativeChat
  const { terminalLastRows, rememberTerminalLastRows } = scope.tabReconciliation
  const { switchTab } = scope.tabSwitching
  const { focusTerminalTap } = scope.liveInput
  const { subscribeToTerminal } = scope.terminalSubscriber
  const { nativeChatStream } = scope.streamDisplay
  const { readMarkdownTab, readFileTab } = scope.documentReaders
  const { notifyTerminalFrameHeight, notifyTerminalFrameWidth } = scope.keyboardState
  const appActive = useAppActive()
  const visibleHandle =
    appActive && !showNativeChat && activeHandle && visibleTerminalHandles.includes(activeHandle)
      ? activeHandle
      : null
  const {
    sendTerminalOrderedInput,
    sendTerminalUserInput,
    sendTerminalUserInputChunks,
    cancelPendingScroll
  } = useMobileSessionTerminalInputSenders(scope, visibleHandle)
  const stopTerminalScroll = useCallback(
    (handle = activeHandleRef.current) => {
      if (handle) {
        terminalRefs.current.get(handle)?.stopScroll()
        cancelPendingScroll(handle)
      }
    },
    [activeHandleRef, terminalRefs, cancelPendingScroll]
  )
  useEffect(() => {
    if (visibleHandle) {
      return () => stopTerminalScroll(visibleHandle)
    }
  }, [visibleHandle, stopTerminalScroll])
  // Store the ref but subscribe only after web-ready so init cannot precede xterm loading.
  const setTerminalWebViewRef = useCallback((handle: string, ref: TerminalWebViewHandle | null) => {
    terminalDiagnosticsRef.current.webViewRef(handle, ref != null)
    if (ref) {
      terminalRefs.current.set(handle, ref)
    } else {
      terminalRefs.current.delete(handle)
      terminalGestureInputBucketsRef.current.delete(handle)
      const queued = terminalGestureInputQueuesRef.current.get(handle)
      if (queued?.timer) {
        clearTimeout(queued.timer)
      }
      terminalGestureInputQueuesRef.current.delete(handle)
      terminalGestureInputInFlightRef.current.delete(handle)
    }
  }, [])

  useEffect(() => {
    // Imperative handles change without layout events; inventory removal owns geometry cleanup.
    const liveHandles = new Set(terminals.map((terminal) => terminal.handle))
    for (const handle of terminalPaneViewportsRef.current.keys()) {
      if (!liveHandles.has(handle)) {
        terminalPaneViewportsRef.current.delete(handle)
      }
    }
  }, [terminals, terminalPaneViewportsRef])

  const keepTerminalLastRows = useCallback(
    (handle: string) => {
      const screen = terminalResume.hasDrawn(handle)
        ? terminalRefs.current.get(handle)?.screenRows?.()
        : null
      if (screen && screen.data.length <= MAX_KEPT_SCREEN_CHARS) {
        rememberTerminalLastRows({ handle, savedAt: Date.now(), ...screen })
      }
    },
    [rememberTerminalLastRows, terminalRefs, terminalResume]
  )
  // A layout cleanup: it still finds the terminals, which the screen's root clears as it goes.
  useLayoutEffect(() => {
    const keepAll = () =>
      terminalRefs.current.forEach((_ref, handle) => keepTerminalLastRows(handle))
    const stopWatching = onPageLeaving(keepAll)
    return () => {
      stopWatching()
      keepAll()
    }
  }, [keepTerminalLastRows, terminalRefs])
  const drawTerminalLastRows = (handle: string) => {
    const last = terminalLastRows.find((rows) => rows.handle === handle)
    const ref = terminalRefs.current.get(handle)
    const chatCovers = showNativeChatRef.current && handle === activeHandleRef.current
    if (last && ref && !chatCovers && !terminalResume.hasDrawn(handle)) {
      terminalResume.setShowsLastRows(handle, true)
      const { cols, rows, data: initialData } = last
      const frame = getTerminalPaneViewport(handle).terminalFrameRef.current
      ref.init({ cols, rows, initialData, frame })
    }
  }
  const drawTerminalLastRowsRef = useRef(drawTerminalLastRows)
  useLayoutEffect(() => {
    drawTerminalLastRowsRef.current = drawTerminalLastRows
  })

  const handleTerminalWebReady = useCallback(
    (handle: string) => {
      const wasAlreadyReady = webReadyHandlesRef.current.has(handle)
      webReadyHandlesRef.current.add(handle)
      if (!wasAlreadyReady) {
        drawTerminalLastRowsRef.current(handle)
      }
      nativeChatStream.notifyWebReady(handle, wasAlreadyReady)
      terminalDiagnosticsRef.current.webViewReady(
        handle,
        wasAlreadyReady,
        handle === activeHandleRef.current
      )
      // A pending resume would only append to the reloaded, empty buffer.
      const showedOutput =
        initializedHandlesRef.current.has(handle) || terminalResume.isCatchingUp(handle)
      if (wasAlreadyReady && showedOutput) {
        // Reload loses the xterm buffer; request fresh scrollback.
        const preserveExplicit = scope.streams.explicitOpenHandlesRef.current.has(handle)
        unsubscribeTerminal(handle)
        terminalResume.documentEmptied(handle)
        if (visibleTerminalHandlesRef.current.includes(handle)) {
          subscribeToTerminal(handle, preserveExplicit ? { intent: 'user' } : undefined)
        }
        return
      }
      if (wasAlreadyReady) {
        // A hidden document that reloaded lost its buffer too.
        terminalResume.documentReloaded(handle)
      }
      // Lagging snapshots can clear a new tab’s active handle; its pending marker still authorizes ready subscribe.
      const isIntendedActive =
        visibleTerminalHandlesRef.current.includes(handle) ||
        pendingSelectionWantsHandle(pendingSelectionRef.current, handle)
      if (isIntendedActive && !terminalUnsubsRef.current.has(handle)) {
        subscribeToTerminal(handle)
      }
    },
    [nativeChatStream, subscribeToTerminal, terminalResume, unsubscribeTerminal]
  )

  const notifyTerminalFrame = useCallback(
    (frame: TerminalFrame) => {
      terminalFrameRef.current = frame
    },
    [terminalFrameRef]
  )

  const notifyTerminalPaneFrame = useCallback(
    (handle: string, frame: TerminalFrame) => {
      if (frame.width <= 0 || frame.height <= 0) {
        return
      }
      const state = getTerminalPaneViewport(handle)
      const previous = state.terminalFrameRef.current
      state.terminalFrameRef.current = frame
      if (!previous || previous.width !== frame.width || previous.height !== frame.height) {
        state.viewportMeasuredRef.current = false
        if (visibleTerminalHandlesRef.current.includes(handle)) {
          const alreadySubscribed = terminalUnsubsRef.current.has(handle)
          notifyTerminalFrameHeight(Math.round(frame.height))
          if (previous && previous.width !== frame.width) {
            notifyTerminalFrameWidth()
          }
          if (!alreadySubscribed) {
            subscribeToTerminal(handle)
          } else if (!previous) {
            // Handle was already subscribed before its first layout; refit in-place now that we have its frame.
            notifyTerminalFrameWidth()
          }
        }
      }
    },
    [
      getTerminalPaneViewport,
      notifyTerminalFrameHeight,
      notifyTerminalFrameWidth,
      subscribeToTerminal
    ]
  )

  const canSplitTerminals =
    !!activeHandle &&
    terminals.some((terminal) => terminal.handle !== activeHandle) &&
    !showNativeChat
  const terminalSplitActive = !showNativeChat && visibleTerminalHandles.length === 2
  const toggleTerminalSplit = useCallback(() => {
    if (terminalSplitActive) {
      setSplitTerminalHandles(null)
      return
    }
    const companion = terminals.find((terminal) => terminal.handle !== activeHandle)
    if (activeHandle && companion) {
      if (terminalUnsubsRef.current.has(companion.handle)) {
        scope.subscriptions.unsubscribeTerminalRef.current(companion.handle)
        terminalResume.forget(companion.handle)
      }
      noteExplicitTerminalOpen(scope, companion.handle, { intent: 'user' })
      setSplitTerminalHandles([activeHandle, companion.handle])
    }
  }, [activeHandle, terminalSplitActive, setSplitTerminalHandles, terminalResume, terminals])

  const focusFrameRef = useRef<ReturnType<typeof requestAnimationFrame> | null>(null)
  const terminalInteractionSeqRef = useRef(0)
  const getTerminalInteractionGeneration = useCallback(() => terminalInteractionSeqRef.current, [])
  const handleTerminalInteraction = useCallback(
    (handle: string) => {
      if (!visibleTerminalHandlesRef.current.includes(handle)) {
        return
      }
      cancelPendingScroll(handle)
      terminalInteractionSeqRef.current += 1
      if (focusFrameRef.current !== null) {
        cancelAnimationFrame(focusFrameRef.current)
        focusFrameRef.current = null
      }
      if (activeHandleRef.current !== handle) {
        switchTab(handle)
      }
    },
    [cancelPendingScroll, switchTab]
  )
  const handleTerminalTap = useCallback(
    (handle: string) => {
      if (!visibleTerminalHandlesRef.current.includes(handle)) {
        return
      }
      const alreadyActive = activeHandleRef.current === handle
      handleTerminalInteraction(handle)
      if (alreadyActive) {
        focusTerminalTap(handle)
        return
      }
      focusFrameRef.current = requestAnimationFrame(() => {
        focusFrameRef.current = null
        if (activeHandleRef.current === handle) {
          focusTerminalTap(handle)
        }
      })
    },
    [focusTerminalTap, handleTerminalInteraction]
  )
  useEffect(
    () => () => {
      if (focusFrameRef.current !== null) {
        cancelAnimationFrame(focusFrameRef.current)
      }
    },
    []
  )

  useReconcileVisibleTerminalSubscriptions(scope)

  // Hidden xterms reflow to a new text size on their own, so the host's record of their screens no longer fits them.
  useEffect(() => {
    terminalResume.forget()
  }, [terminalResume, terminalTextScale])

  useEffect(() => {
    if (activeSessionTab?.type !== 'markdown' || activeSessionTabTypeRef.current !== 'markdown') {
      return
    }
    if (orphanedMarkdownTabIdsRef?.current.has(activeSessionTab.id)) {
      return
    }
    const doc = markdownDocs.get(activeSessionTab.id)
    if (!doc) {
      void readMarkdownTab(activeSessionTab)
    }
  }, [
    activeSessionTab,
    activeSessionTabTypeRef,
    markdownDocs,
    orphanedMarkdownTabIds,
    orphanedMarkdownTabIdsRef,
    readMarkdownTab
  ])

  useEffect(() => {
    if (activeSessionTab?.type !== 'file') {
      return
    }
    const doc = fileDocs.get(activeSessionTab.id)
    if (!doc) {
      void readFileTab(activeSessionTab)
    }
  }, [activeSessionTab, fileDocs, readFileTab])
  return {
    sendTerminalUserInput,
    sendTerminalUserInputChunks,
    sendTerminalOrderedInput,
    stopTerminalScroll,
    setTerminalWebViewRef,
    keepTerminalLastRows,
    handleTerminalWebReady,
    notifyTerminalFrame,
    notifyTerminalPaneFrame,
    canSplitTerminals,
    terminalSplitActive,
    toggleTerminalSplit,
    getTerminalInteractionGeneration,
    handleTerminalInteraction,
    handleTerminalTap
  }
}
