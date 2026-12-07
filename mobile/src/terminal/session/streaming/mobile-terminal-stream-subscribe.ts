import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { isTerminalSubscribedAck } from '../../../transport/rpc/rpc-client-terminal-subscription'
import { isTerminalCoveredByNativeChat } from '../../../session/native-chat/conversation/mobile-native-chat-terminal-stream'
import {
  pendingSelectionHandle,
  withoutPendingHandle
} from '../../../session/tabs/pending-session-selection'
import { keepsTerminalPaneVisible } from '../pane-layout/mobile-terminal-pane-layout'
import type { MobileSessionTerminalListModel } from '../inventory/use-mobile-session-terminal-list'
import type { MobileSessionTerminalSubscriptionFoundationModel } from './use-mobile-session-terminal-subscription-foundation'
import type { TerminalWebViewHandle } from '../../webview/terminal-webview-contract'
import { terminalDisplayModeAdopter } from './terminal-stream-layout'

type Ref<T> = { current: T }

export type MobileTerminalSubscribeOptions = { intent?: 'user' }

export type ExplicitOpenIntentTracker = {
  userOpenIntent: boolean
  markAcknowledged: () => void
  restoreIfUnacknowledged: () => void
}

export function noteExplicitTerminalOpen(
  scope: {
    explicitOpenHandlesRef: Ref<Set<string>>
    terminalUnsubsRef: Ref<ReadonlyMap<string, unknown>>
    subscribingHandlesRef: Ref<ReadonlySet<string>>
    leaseOnlyHandlesRef: Ref<ReadonlySet<string>>
    client?: unknown
    clientId?: string | null
    showNativeChatRef?: Ref<boolean>
    activeHandleRef?: Ref<string | null>
    terminalModesRef?: Ref<ReadonlyMap<string, string>>
    unsubscribeTerminalRef?: Ref<(handle: string) => void>
    terminalResume?: { forget: (handle?: string) => void }
  },
  handle: string,
  options: MobileTerminalSubscribeOptions | undefined
): void {
  if (options?.intent !== 'user') {
    return
  }
  const mode = scope.terminalModesRef?.current.get(handle)
  if (
    scope.client &&
    scope.clientId != null &&
    scope.unsubscribeTerminalRef &&
    scope.terminalUnsubsRef.current.has(handle) &&
    !scope.subscribingHandlesRef.current.has(handle) &&
    !scope.leaseOnlyHandlesRef.current.has(handle) &&
    (mode === undefined || mode === 'desktop') &&
    !(
      scope.showNativeChatRef &&
      scope.activeHandleRef &&
      isTerminalCoveredByNativeChat(
        scope.showNativeChatRef.current,
        scope.activeHandleRef.current,
        handle
      )
    )
  ) {
    scope.unsubscribeTerminalRef.current(handle)
    scope.terminalResume?.forget(handle)
  }
  if (
    scope.leaseOnlyHandlesRef.current.has(handle) ||
    (!scope.terminalUnsubsRef.current.has(handle) &&
      !scope.subscribingHandlesRef.current.has(handle))
  ) {
    scope.explicitOpenHandlesRef.current.add(handle)
  }
}

export function clearPendingTerminalSelection(
  scope: MobileSessionTerminalListModel,
  clearLaunched = false
): void {
  const current = scope.pendingSelectionRef.current
  const launched = clearLaunched && current?.kind === 'launched'
  const dropped = launched ? current.surface.handle : pendingSelectionHandle(current)
  scope.pendingSelectionRef.current = withoutPendingHandle(launched ? null : current)
  if (dropped && !scope.visibleTerminalHandlesRef?.current.includes(dropped)) {
    scope.explicitOpenHandlesRef?.current.delete(dropped)
  }
}

export function applyActiveTabTerminalSelection(args: {
  scope: MobileSessionTerminalListModel
  active: { id: string; type: string; terminal?: string | null }
  followsHost: boolean
  pendingHandle: string | null
  pendingTabId: string | null
  unsubscribeTerminal: (handle: string) => void
  subscribeToTerminal: (handle: string, options?: MobileTerminalSubscribeOptions) => void
}): void {
  const { scope, active, followsHost, pendingHandle, pendingTabId } = args
  const nextHandle =
    active.type === 'terminal' && typeof active.terminal === 'string' ? active.terminal : null
  const awaitingRouteOpen = scope.awaitingInitialRouteOpenRef?.current ?? false
  const isInitialRouteOpen =
    !followsHost && (awaitingRouteOpen === true || awaitingRouteOpen === active.id)
  if (scope.awaitingInitialRouteOpenRef) {
    // Keep route-open intent armed only while the initially selected terminal row waits for its handle.
    scope.awaitingInitialRouteOpenRef.current =
      !followsHost && isInitialRouteOpen && active.type === 'terminal' && nextHandle === null
        ? active.id
        : false
  }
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
  const isExplicit =
    !followsHost &&
    (isInitialRouteOpen ||
      pendingHandle === nextHandle ||
      (pendingTabId !== null && active.id === pendingTabId))
  if (nextHandle) {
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
  scope: MobileSessionTerminalSubscriptionFoundationModel,
  handle: string,
  covered: boolean,
  onEnd: () => void
) {
  scope.subscribingHandlesRef.current.add(handle)
  scope.leaseOnlyHandlesRef.current[covered ? 'add' : 'delete'](handle)
  scope.terminalModesRef.current.delete(handle)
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
    onEnd: () => (onEnd(), explicitOpenIntent.restoreIfUnacknowledged())
  })
  return {
    seq,
    explicitOpenIntent,
    lifetime,
    adoptDisplayMode: terminalDisplayModeAdopter(
      scope.setTerminalModes,
      handle,
      scope.terminalModesRef
    )
  }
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
