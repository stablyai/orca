import { useRef, useCallback, useLayoutEffect, useState } from 'react'
import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../../../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { useSessionRouteRequest } from '../../../session/use-session-route-request'
import type { MobileSessionNativeChatDictationModel } from '../../../session/use-mobile-session-native-chat-dictation'
import type { MobileDisplayMode } from '../mobile-terminal-model'
import * as streamSub from './mobile-terminal-stream-subscribe'
import { TerminalResumeState } from './terminal-stream-resume'

type MobileSessionTerminalSubscriptionFoundationScope = Pick<
  MobileSessionNativeChatDictationModel,
  | 'hostId'
  | 'worktreeId'
  | 'setCoveredStreamRevision'
  | 'setTerminalKeyboardMetrics'
  | 'terminalCwdRef'
  | 'terminalRefs'
  | 'terminalUnsubsRef'
  | 'subscribingHandlesRef'
  | 'explicitOpenHandlesRef'
  | 'leaseOnlyHandlesRef'
  | 'initializedHandlesRef'
  | 'terminalDiagnosticsRef'
  | 'viewportResubscribeBudgetRef'
  | 'webReadyHandlesRef'
  | 'activeHandleRef'
  | 'subscribeSeqRef'
  | 'layoutSeqRef'
  | 'nativeChatInputLeaseReadyRef'
  | 'clearNativeChatInputLease'
  | 'visibleTerminalHandlesRef'
  | 'pendingSelectionRef'
>

export function useMobileSessionTerminalSubscriptionFoundation(
  scope: MobileSessionTerminalSubscriptionFoundationScope
) {
  const {
    hostId,
    worktreeId,
    setCoveredStreamRevision,
    setTerminalKeyboardMetrics,
    terminalCwdRef,
    terminalRefs,
    terminalUnsubsRef,
    subscribingHandlesRef,
    explicitOpenHandlesRef,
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
  const terminalModesRef = useRef<Map<string, MobileDisplayMode>>(new Map())
  const openIntentRequest = useSessionRouteRequest(BRIDGE_OPEN_INTENT_ROUTE_PARAM)
  const awaitingInitialRouteOpenRef = useRef<boolean | string>(false)
  const consumedOpenIntentRef = useRef<typeof openIntentRequest>(null)
  const routeScopeRef = useRef(`${hostId}\0${worktreeId}`)
  useLayoutEffect(() => {
    const next = `${hostId}\0${worktreeId}`
    if (routeScopeRef.current !== next) {
      routeScopeRef.current = next
      awaitingInitialRouteOpenRef.current = false
    }
    if (openIntentRequest && openIntentRequest !== consumedOpenIntentRef.current) {
      consumedOpenIntentRef.current = openIntentRequest
      if (openIntentRequest.value !== '') {
        awaitingInitialRouteOpenRef.current = true
      }
    }
  }, [hostId, openIntentRequest, worktreeId])
  const getTerminalRef = useCallback((handle: string | null) => {
    return handle ? terminalRefs.current.get(handle) : undefined
  }, [])

  const unsubscribeTerminal = useCallback(
    (handle: string, options?: streamSub.MobileTerminalUnsubscribeOptions) => {
      terminalUnsubsRef.current.get(handle)?.()
      terminalUnsubsRef.current.delete(handle)
      const keep =
        subscribingHandlesRef.current.delete(handle) ||
        options?.preserveExplicitOpen ||
        streamSub.hasPendingViewportClaim(explicitOpenHandlesRef.current, handle)
      if (!leaseOnlyHandlesRef.current.delete(handle) && !keep) {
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
        const preserveExplicitOpen = streamSub.preservesExplicitOpenOnRelease(scope, handle)
        unsubscribeTerminalRef.current(handle, { preserveExplicitOpen })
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
    terminalModesRef.current.clear()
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
    terminalModesRef,
    openIntentRequest,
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
