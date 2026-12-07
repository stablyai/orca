import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { isTerminalSubscribedAck } from '../../../transport/rpc/rpc-client-terminal-subscription'
import { isTerminalCoveredByNativeChat } from '../../../session/native-chat/conversation/mobile-native-chat-terminal-stream'
import {
  pendingSelectionHandle,
  withoutPendingHandle,
  type PendingSessionSelection
} from '../../../session/tabs/pending-session-selection'
import { keepsTerminalPaneVisible } from '../pane-layout/mobile-terminal-pane-layout'
import type { TerminalWebViewHandle } from '../../webview/terminal-webview-contract'

export type MobileTerminalSubscribeOptions = {
  intent?: 'user'
}

export type ExplicitOpenIntentTracker = {
  userOpenIntent: boolean
  markAcknowledged: () => void
  restoreIfUnacknowledged: () => void
}

export function noteExplicitTerminalOpen(
  scope: {
    explicitOpenHandlesRef: { current: Set<string> }
    terminalUnsubsRef: { current: ReadonlyMap<string, unknown> }
    subscribingHandlesRef: { current: ReadonlySet<string> }
    leaseOnlyHandlesRef: { current: ReadonlySet<string> }
  },
  handle: string,
  options: MobileTerminalSubscribeOptions | undefined
): void {
  if (
    options?.intent === 'user' &&
    (scope.leaseOnlyHandlesRef.current.has(handle) ||
      (!scope.terminalUnsubsRef.current.has(handle) &&
        !scope.subscribingHandlesRef.current.has(handle)))
  ) {
    scope.explicitOpenHandlesRef.current.add(handle)
  }
}

export function clearPendingTerminalSelection(
  scope: {
    pendingSelectionRef: { current: PendingSessionSelection | null }
    explicitOpenHandlesRef?: { current: Set<string> }
    visibleTerminalHandlesRef?: { current: readonly string[] }
  },
  clearLaunched = false
): void {
  const current = scope.pendingSelectionRef.current
  const dropped =
    clearLaunched && current?.kind === 'launched'
      ? current.surface.handle
      : pendingSelectionHandle(current)
  scope.pendingSelectionRef.current = withoutPendingHandle(
    clearLaunched && current?.kind === 'launched' ? null : current
  )
  if (dropped && !scope.visibleTerminalHandlesRef?.current.includes(dropped)) {
    scope.explicitOpenHandlesRef?.current.delete(dropped)
  }
}

export function applyActiveTabTerminalSelection(args: {
  scope: {
    activeHandleRef: { current: string | null }
    visibleTerminalHandlesRef?: { current: readonly string[] }
    awaitingInitialRouteOpenRef?: { current: boolean }
    setActiveHandle: (handle: string | null) => void
  }
  active: { id: string; type: string; terminal?: string | null }
  followsHost: boolean
  pendingHandle: string | null
  pendingTabId: string | null
  unsubscribeTerminal: (handle: string) => void
  subscribeToTerminal: (handle: string, options?: MobileTerminalSubscribeOptions) => void
}): void {
  const { scope, active, followsHost, pendingHandle, pendingTabId } = args
  const isInitialRouteOpen = !followsHost && (scope.awaitingInitialRouteOpenRef?.current ?? false)
  if (!followsHost && scope.awaitingInitialRouteOpenRef) {
    scope.awaitingInitialRouteOpenRef.current = false
  }
  const nextHandle =
    active.type === 'terminal' && typeof active.terminal === 'string' ? active.terminal : null
  const previous = scope.activeHandleRef.current
  if (
    previous &&
    previous !== nextHandle &&
    !keepsTerminalPaneVisible(previous, scope.visibleTerminalHandlesRef?.current)
  ) {
    args.unsubscribeTerminal(previous)
  }
  scope.activeHandleRef.current = nextHandle
  scope.setActiveHandle(nextHandle)
  if (nextHandle) {
    const isExplicit =
      !followsHost &&
      (isInitialRouteOpen ||
        pendingHandle === nextHandle ||
        (pendingTabId !== null && active.id === pendingTabId))
    args.subscribeToTerminal(nextHandle, isExplicit ? { intent: 'user' } : undefined)
  }
}

export function createExplicitOpenIntentTracker(
  explicitOpenHandles: Set<string>,
  handle: string,
  covered: boolean,
  isStillCovered?: () => boolean
): ExplicitOpenIntentTracker {
  const hadIntent = explicitOpenHandles.has(handle)
  const userOpenIntent = !covered && hadIntent
  let acknowledged = false
  return {
    userOpenIntent,
    markAcknowledged() {
      if (acknowledged) {
        return
      }
      acknowledged = true
      // Drop latent explicit intent once a chat-covered lease is confirmed under a committed chat view.
      if (userOpenIntent || (covered && hadIntent && (isStillCovered?.() ?? true))) {
        explicitOpenHandles.delete(handle)
      }
    },
    restoreIfUnacknowledged() {
      if (userOpenIntent && !acknowledged) {
        explicitOpenHandles.add(handle)
      }
    }
  }
}

export function armMobileTerminalSubscription(
  scope: {
    subscribingHandlesRef: { current: Set<string> }
    leaseOnlyHandlesRef: { current: Set<string> }
    subscribeSeqRef: { current: Map<string, number> }
    explicitOpenHandlesRef: { current: Set<string> }
    showNativeChatRef: { current: boolean }
    activeHandleRef: { current: string | null }
    getTerminalRef: (handle: string | null) => TerminalWebViewHandle | undefined
    scheduleDelayedAction: (fn: () => void, ms: number) => void
  },
  handle: string,
  covered: boolean,
  onEnd: () => void
) {
  scope.subscribingHandlesRef.current.add(handle)
  if (covered) {
    scope.leaseOnlyHandlesRef.current.add(handle)
  } else {
    scope.leaseOnlyHandlesRef.current.delete(handle)
  }
  const seq = (scope.subscribeSeqRef.current.get(handle) ?? 0) + 1
  scope.subscribeSeqRef.current.set(handle, seq)
  let lifetime!: ReturnType<typeof createMobileTerminalStreamLifetime>
  const explicitOpenIntent = createExplicitOpenIntentTracker(
    scope.explicitOpenHandlesRef.current,
    handle,
    covered,
    () =>
      lifetime.isCurrent() &&
      isTerminalCoveredByNativeChat(
        scope.showNativeChatRef.current,
        scope.activeHandleRef.current,
        handle
      )
  )
  lifetime = createMobileTerminalStreamLifetime({
    isSubscriptionCurrent: () => scope.subscribeSeqRef.current.get(handle) === seq,
    currentTerminal: () => scope.getTerminalRef(handle),
    scheduleDelayedAction: scope.scheduleDelayedAction,
    onEnd: () => {
      onEnd()
      explicitOpenIntent.restoreIfUnacknowledged()
    }
  })
  return { seq, explicitOpenIntent, lifetime }
}

/** A retired stream stays retired even when a cache clear reuses its numeric sequence. */
export function createMobileTerminalStreamLifetime(args: {
  isSubscriptionCurrent: () => boolean
  currentTerminal: () => TerminalWebViewHandle | undefined
  scheduleDelayedAction: (fn: () => void, ms: number) => void
  onEnd: () => void
}) {
  let ended = false
  let pendingFit = 0
  const isCurrent = () => !ended && args.isSubscriptionCurrent()
  return {
    isCurrent,
    end() {
      if (!ended) {
        ended = true
        args.onEnd()
      }
    },
    wrapUnsubscribe(unsubscribe: () => void) {
      return () => {
        ended = true
        unsubscribe()
      }
    },
    scheduleSettledFit(ref: TerminalWebViewHandle | undefined) {
      const requestedFit = ++pendingFit
      if (!ref) {
        return
      }
      // Only the latest accepted layout may refit the same document after settling.
      args.scheduleDelayedAction(() => {
        if (isCurrent() && pendingFit === requestedFit && args.currentTerminal() === ref) {
          ref.resetZoom()
        }
      }, 200)
    }
  }
}

export function subscribeMobileTerminalSafely(
  client: Pick<RpcClient, 'subscribe'>,
  params: Record<string, unknown>,
  onData: Parameters<RpcClient['subscribe']>[2],
  onSynchronousError: () => void,
  intent?: ExplicitOpenIntentTracker
): () => void {
  const requestParams = intent?.userOpenIntent ? { ...params, intent: 'user' as const } : params
  const handleData: Parameters<RpcClient['subscribe']>[2] = intent
    ? (result) => {
        if (isTerminalSubscribedAck(result)) {
          intent.markAcknowledged()
        }
        onData(result)
      }
    : onData
  try {
    return client.subscribe('terminal.subscribe', requestParams, handleData)
  } catch {
    // Synchronous subscribe failures still need to release the subscribing marker.
    onSynchronousError()
    return () => {}
  }
}
