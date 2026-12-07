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
type SubFoundation = MobileSessionTerminalSubscriptionFoundationModel
type DeferredOpenScope = Pick<
  SubFoundation,
  'explicitOpenHandlesRef' | 'terminalModesRef' | 'unsubscribeTerminalRef' | 'terminalResume'
>
type ActiveTabScope = Pick<
  MobileSessionTerminalListModel,
  'awaitingInitialRouteOpenRef' | 'activeHandleRef' | 'setActiveHandle'
> & { visibleTerminalHandlesRef?: Ref<readonly string[]> }
type ExplicitOpenScope = Partial<SubFoundation> &
  Pick<
    SubFoundation,
    'explicitOpenHandlesRef' | 'terminalUnsubsRef' | 'subscribingHandlesRef' | 'leaseOnlyHandlesRef'
  >
export type MobileTerminalSubscribeOptions = { intent?: 'user' }
export type ExplicitOpenIntentTracker = {
  userOpenIntent: boolean
  markAcknowledged: () => void
  restoreIfUnacknowledged: () => void
}

const isCoveredByChat = (s: ExplicitOpenScope, h: string): boolean =>
  !!s.showNativeChatRef &&
  !!s.activeHandleRef &&
  isTerminalCoveredByNativeChat(s.showNativeChatRef.current, s.activeHandleRef.current, h)

export function setPendingOpenTarget(
  scope: { awaitingInitialRouteOpenRef?: Ref<boolean | string> },
  value: boolean | string
): void {
  if (scope.awaitingInitialRouteOpenRef) {
    scope.awaitingInitialRouteOpenRef.current = value
  }
}

export function noteExplicitTerminalOpen(
  scope: ExplicitOpenScope,
  handle: string,
  options?: MobileTerminalSubscribeOptions
): void {
  if (options?.intent !== 'user') {
    return
  }
  setPendingOpenTarget(scope, false)
  const unsub = scope.terminalUnsubsRef.current.has(handle)
  const busy = scope.subscribingHandlesRef.current.has(handle)
  const lease = scope.leaseOnlyHandlesRef.current.has(handle)
  const mode = scope.terminalModesRef?.current.get(handle)
  if (
    scope.client &&
    scope.clientId != null &&
    scope.unsubscribeTerminalRef &&
    unsub &&
    !busy &&
    !lease &&
    (mode === undefined || mode === 'desktop') &&
    !isCoveredByChat(scope, handle)
  ) {
    scope.unsubscribeTerminalRef.current(handle)
    scope.terminalResume?.forget(handle)
  }
  if (lease || !scope.terminalUnsubsRef.current.has(handle) || busy) {
    scope.explicitOpenHandlesRef.current.add(handle)
  }
}

export function consumeDeferredExplicitOpen(
  scope: DeferredOpenScope,
  handle: string,
  wasExplicit: boolean,
  covered: boolean
): boolean {
  if (wasExplicit || covered || !scope.explicitOpenHandlesRef.current.has(handle)) {
    return false
  }
  const mode = scope.terminalModesRef.current.get(handle)
  if (mode !== undefined && mode !== 'desktop') {
    scope.explicitOpenHandlesRef.current.delete(handle)
    return false
  }
  scope.unsubscribeTerminalRef.current(handle)
  scope.terminalResume.forget(handle)
  return true
}

export function clearPendingTerminalSelection(
  scope: MobileSessionTerminalListModel,
  nextOpen: boolean | string = false
): void {
  const current = scope.pendingSelectionRef.current
  const launched = nextOpen === true && current?.kind === 'launched'
  const dropped = launched ? current.surface.handle : pendingSelectionHandle(current)
  scope.pendingSelectionRef.current = withoutPendingHandle(launched ? null : current)
  if (nextOpen !== false) {
    setPendingOpenTarget(scope, nextOpen === true ? false : nextOpen)
  }
  if (dropped && !scope.visibleTerminalHandlesRef?.current.includes(dropped)) {
    scope.explicitOpenHandlesRef?.current.delete(dropped)
  }
}

export function applyActiveTabTerminalSelection(args: {
  scope: ActiveTabScope
  active: { id: string; type: string; terminal?: string | null }
  followsHost: boolean
  pendingTabId: string | null
  unsubscribeTerminal: (handle: string) => void
  subscribeToTerminal: (handle: string, options?: MobileTerminalSubscribeOptions) => void
}): void {
  const { scope, active, followsHost, pendingTabId } = args
  const nextHandle =
    active.type === 'terminal' && typeof active.terminal === 'string' ? active.terminal : null
  const awaiting = scope.awaitingInitialRouteOpenRef?.current ?? false
  const isExplicit = !followsHost && (awaiting === true || awaiting === active.id)
  const keepPending =
    !followsHost && pendingTabId !== null && awaiting === pendingTabId && awaiting !== active.id
  setPendingOpenTarget(
    scope,
    keepPending
      ? awaiting
      : isExplicit && active.type === 'terminal' && nextHandle === null
        ? active.id
        : false
  )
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
      if (!acknowledged) {
        acknowledged = true
        if (userOpenIntent || (covered && hadIntent && (isStillCovered?.() ?? true))) {
          explicitOpenHandles.delete(handle)
        }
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
    () => lifetime.isCurrent() && isCoveredByChat(scope, handle)
  )
  lifetime = createMobileTerminalStreamLifetime({
    isSubscriptionCurrent: () => scope.subscribeSeqRef.current.get(handle) === seq,
    currentTerminal: () => scope.getTerminalRef(handle),
    scheduleDelayedAction: scope.scheduleDelayedAction,
    onEnd: () => (onEnd(), explicitOpenIntent.restoreIfUnacknowledged())
  })
  const adoptDisplayMode = terminalDisplayModeAdopter(
    scope.setTerminalModes,
    handle,
    scope.terminalModesRef
  )
  return { seq, explicitOpenIntent, lifetime, adoptDisplayMode }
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
  const handleData: Parameters<RpcClient['subscribe']>[2] = (result) => {
    if (intent && isTerminalSubscribedAck(result)) {
      intent.markAcknowledged()
    }
    onData(result)
  }
  try {
    return client.subscribe('terminal.subscribe', requestParams, intent ? handleData : onData)
  } catch {
    onSynchronousError()
    return () => {}
  }
}
