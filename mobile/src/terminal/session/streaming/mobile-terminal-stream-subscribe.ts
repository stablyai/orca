import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  pendingSelectionHandle,
  withoutPendingHandle,
  type PendingSessionSelection
} from '../../../session/tabs/pending-session-selection'
import type { TerminalWebViewHandle } from '../../webview/terminal-webview-contract'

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

export type MobileTerminalSubscribeOptions = { intent?: 'user' }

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
    (!scope.terminalUnsubsRef.current.has(handle) ||
      scope.leaseOnlyHandlesRef.current.has(handle)) &&
    !scope.subscribingHandlesRef.current.has(handle)
  ) {
    scope.explicitOpenHandlesRef.current.add(handle)
  }
}

export function tabApplySubscribeOptions(
  isExplicitSelection: boolean,
  followsHost: boolean
): MobileTerminalSubscribeOptions | undefined {
  return !followsHost && isExplicitSelection ? { intent: 'user' } : undefined
}

export function clearPendingTerminalSelection(
  scope: {
    pendingSelectionRef: { current: PendingSessionSelection | null }
    explicitOpenHandlesRef: { current: Set<string> }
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
    scope.explicitOpenHandlesRef.current.delete(dropped)
  }
}

export function reconcileVisibleTerminalSubscriptions(args: {
  visible: readonly string[]
  connState: string
  previousConnState: string
  subscribedHandles: ReadonlyMap<string, unknown>
  explicitOpenHandles: Set<string>
  isPendingSelected?: (handle: string) => boolean
  canResume: (handle: string) => boolean
  unsubscribeTerminal: (handle: string) => void
  subscribeToTerminal: (handle: string, options?: MobileTerminalSubscribeOptions) => void
}): void {
  const lostConnection = args.previousConnState === 'connected' && args.connState !== 'connected'
  for (const handle of args.subscribedHandles.keys()) {
    if (!args.visible.includes(handle) || (lostConnection && args.canResume(handle))) {
      args.unsubscribeTerminal(handle)
    }
  }
  for (const handle of args.explicitOpenHandles) {
    if (!args.visible.includes(handle) && !args.isPendingSelected?.(handle)) {
      args.explicitOpenHandles.delete(handle)
    }
  }
  if (args.connState === 'connected') {
    for (const handle of args.visible) {
      args.subscribeToTerminal(handle)
    }
  }
}

export function buildMobileTerminalSubscribeParams(args: {
  handle: string
  clientId: string
  viewport: { cols: number; rows: number } | undefined
  capabilities: Record<string, unknown>
  resumeParams: Record<string, unknown>
  snapshotByteBudget: number | undefined
  userOpenIntent: boolean
}): Record<string, unknown> {
  return {
    terminal: args.handle,
    client: { id: args.clientId, type: 'mobile' as const },
    viewport: args.viewport,
    capabilities: args.capabilities,
    ...args.resumeParams,
    // Omit absent native budgets to preserve older hosts’ subscribe shape.
    ...(args.snapshotByteBudget === undefined
      ? {}
      : { snapshotByteBudget: args.snapshotByteBudget }),
    ...(args.userOpenIntent ? { intent: 'user' as const } : {})
  }
}

export function createExplicitOpenIntentTracker(
  explicitOpenHandles: Set<string>,
  handle: string,
  covered: boolean
): {
  userOpenIntent: boolean
  markSent: () => void
  restoreIfUnsent: () => void
} {
  const userOpenIntent = !covered && explicitOpenHandles.has(handle)
  let sent = false
  return {
    userOpenIntent,
    markSent() {
      if (userOpenIntent && !sent) {
        sent = true
        explicitOpenHandles.delete(handle)
      }
    },
    restoreIfUnsent() {
      if (userOpenIntent && !sent) {
        explicitOpenHandles.add(handle)
      }
    }
  }
}

export function subscribeMobileTerminalSafely(
  client: Pick<RpcClient, 'subscribe'>,
  params: unknown,
  onData: Parameters<RpcClient['subscribe']>[2],
  onSynchronousError: () => void,
  options?: Parameters<RpcClient['subscribe']>[3]
): () => void {
  try {
    return client.subscribe('terminal.subscribe', params, onData, options)
  } catch {
    // Synchronous subscribe failures still need to release the subscribing marker.
    onSynchronousError()
    return () => {}
  }
}
