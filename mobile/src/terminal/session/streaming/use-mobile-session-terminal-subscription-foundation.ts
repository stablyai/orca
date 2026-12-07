import { useRef, useCallback, useState } from 'react'
import type { MobileSessionNativeChatDictationModel } from '../../../session/use-mobile-session-native-chat-dictation'
import { TerminalResumeState } from './terminal-stream-resume'

export function useMobileSessionTerminalSubscriptionFoundation(
  scope: MobileSessionNativeChatDictationModel
) {
  const {
    setCoveredStreamRevision,
    setTerminalKeyboardMetrics,
    terminalCwdRef,
    terminalRefs,
    terminalUnsubsRef,
    subscribingHandlesRef,
    leaseOnlyHandlesRef,
    initializedHandlesRef,
    terminalDiagnosticsRef,
    viewportResubscribeBudgetRef,
    webReadyHandlesRef,
    activeHandleRef,
    subscribeSeqRef,
    layoutSeqRef,
    nativeChatInputLeaseReadyRef,
    clearNativeChatInputLease
  } = scope
  const [terminalResume] = useState(() => new TerminalResumeState())
  // Track explicit user terminal opens across deferred WebView-ready/layout retries until subscribe arms.
  const explicitOpenHandlesRef = useRef<Set<string>>(new Set())
  // True once per workspace route open until the first non-empty tab snapshot is applied.
  const awaitingInitialRouteOpenRef = useRef(true)
  const getTerminalRef = useCallback((handle: string | null) => {
    return handle ? terminalRefs.current.get(handle) : undefined
  }, [])

  const unsubscribeTerminal = useCallback(
    (handle: string) => {
      terminalUnsubsRef.current.get(handle)?.()
      terminalUnsubsRef.current.delete(handle)
      subscribingHandlesRef.current.delete(handle)
      // Preserve pending explicit-open intent across a Native Chat lease-to-output handoff.
      const wasLeaseOnly = leaseOnlyHandlesRef.current.delete(handle)
      if (!wasLeaseOnly) {
        explicitOpenHandlesRef.current.delete(handle)
      }
      terminalDiagnosticsRef.current.terminalUnsubscribed(handle)
      subscribeSeqRef.current.set(handle, (subscribeSeqRef.current.get(handle) ?? 0) + 1)
      // Reset sequence state so a fresh subscription’s first snapshot cannot look stale.
      layoutSeqRef.current.delete(handle)
      // A new subscription needs its own snapshot before cell diffs can safely redraw.
      initializedHandlesRef.current.delete(handle)
      // Signal teardown when rendered lease was already false: batched subscribed/end or end alone would otherwise never rerun stream recovery, covered or not.
      // An actually rendered lease already triggers recovery through state; another signal there would rerender the route twice.
      const leaseWasOnScreen = nativeChatInputLeaseReadyRef.current
      const leaseDropped = clearNativeChatInputLease(handle)
      if ((!leaseDropped || !leaseWasOnScreen) && handle === activeHandleRef.current) {
        setCoveredStreamRevision((revision) => revision + 1)
      }
    },
    [clearNativeChatInputLease, nativeChatInputLeaseReadyRef]
  )
  const unsubscribeTerminalRef = useRef(unsubscribeTerminal)
  // PTY event callbacks fire before passive effects flush, so they need the current unsubscribe.
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  unsubscribeTerminalRef.current = unsubscribeTerminal

  // An unmounted pane took its xterm with it; the next mount is a new document that needs a snapshot.
  // Chat's lease-only stream never drew into the document, so it stays.
  const releaseTerminalDocument = useCallback(
    (handle: string) => {
      if (terminalUnsubsRef.current.has(handle) && !leaseOnlyHandlesRef.current.has(handle)) {
        unsubscribeTerminalRef.current(handle)
      }
      webReadyHandlesRef.current.delete(handle)
      terminalResume.forget(handle)
    },
    [terminalResume]
  )

  const clearTerminalCache = useCallback(() => {
    terminalUnsubsRef.current.forEach((unsub) => unsub())
    clearNativeChatInputLease()
    terminalUnsubsRef.current.clear()
    subscribingHandlesRef.current.clear()
    explicitOpenHandlesRef.current.clear()
    leaseOnlyHandlesRef.current.clear()
    initializedHandlesRef.current.clear()
    terminalResume.forget()
    terminalDiagnosticsRef.current.clearTerminalCache()
    viewportResubscribeBudgetRef.current.clear()
    webReadyHandlesRef.current.clear()
    subscribeSeqRef.current.clear()
    layoutSeqRef.current.clear()
    terminalCwdRef.current.clear()
    setTerminalKeyboardMetrics(new Map())
    for (const term of terminalRefs.current.values()) {
      term.clear()
    }
  }, [clearNativeChatInputLease, terminalResume])
  return {
    terminalResume,
    explicitOpenHandlesRef,
    awaitingInitialRouteOpenRef,
    getTerminalRef,
    unsubscribeTerminal,
    unsubscribeTerminalRef,
    releaseTerminalDocument,
    clearTerminalCache
  }
}

export type MobileSessionTerminalSubscriptionFoundationModel =
  MobileSessionNativeChatDictationModel &
    ReturnType<typeof useMobileSessionTerminalSubscriptionFoundation>
