import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { isTerminalSubscribedAck } from '../../../transport/rpc/rpc-client-terminal-subscription'
import { isTerminalCoveredByNativeChat } from '../../../session/native-chat/conversation/mobile-native-chat-terminal-stream'
import * as ps from '../../../session/tabs/pending-session-selection'
import { keepsTerminalPaneVisible } from '../pane-layout/mobile-terminal-pane-layout'
import type { MobileSessionTerminalListModel } from '../inventory/use-mobile-session-terminal-list'
import type { MobileSessionTerminalSubscriptionFoundationModel } from './use-mobile-session-terminal-subscription-foundation'
import type { TerminalWebViewHandle } from '../../webview/terminal-webview-contract'
import { terminalViewportUpdate } from '../../host-operations/mobile-terminal-operations'
import { terminalDisplayModeAdopter } from './terminal-stream-layout'

type Sub = MobileSessionTerminalSubscriptionFoundationModel
type SubFn = (handle: string, options?: MobileTerminalSubscribeOptions) => void
type List = Partial<Omit<MobileSessionTerminalListModel, 'subscribeToTerminal'>> & {
  subscribeToTerminal?: SubFn
}
export type MobileTerminalSubscribeOptions = { intent?: 'user' }
export type MobileTerminalUnsubscribeOptions = { preserveExplicitOpen?: boolean }
export type ExplicitOpenIntentTracker = {
  userOpenIntent: boolean
  markAcknowledged: () => void
  restoreIfUnacknowledged: () => void
}
const coveredByChat = (s: Partial<Sub>, h: string) =>
  !!s.showNativeChatRef &&
  !!s.activeHandleRef &&
  isTerminalCoveredByNativeChat(s.showNativeChatRef.current, s.activeHandleRef.current, h)
export function setPendingOpenTarget(s: Partial<Sub>, v: boolean | string): void {
  if (s.awaitingInitialRouteOpenRef) {
    s.awaitingInitialRouteOpenRef.current = v
  }
}
export const preservesExplicitOpenOnRelease = (s: Partial<Sub>, h: string) =>
  Boolean(
    s.visibleTerminalHandlesRef?.current.includes(h) ||
    ps.pendingSelectionWantsHandle(s.pendingSelectionRef?.current ?? null, h)
  )
export function applyPendingRouteOpen(s: Partial<Sub>, subscribe: SubFn): void {
  if (s.awaitingInitialRouteOpenRef?.current !== true) {
    return
  }
  const h = s.activeHandleRef?.current
  const tabType = s.activeSessionTabTypeRef?.current
  if (h) {
    subscribe(h, { intent: 'user' })
  } else if (tabType !== null) {
    s.awaitingInitialRouteOpenRef.current =
      tabType === 'terminal' ? (s.activeSessionTabIdRef?.current ?? true) : false
  }
}
export function noteExplicitTerminalOpen(
  s: Partial<Sub>,
  h: string,
  opts?: MobileTerminalSubscribeOptions
): void {
  if (opts?.intent !== 'user') {
    return
  }
  setPendingOpenTarget(s, false)
  const unsub = s.terminalUnsubsRef?.current.has(h) ?? false
  const busy = s.subscribingHandlesRef?.current.has(h) ?? false
  const lease = s.leaseOnlyHandlesRef?.current.has(h) ?? false
  const mode = s.terminalModesRef?.current.get(h)
  const vp = s.getTerminalPaneViewport?.(h).viewportRef.current ?? s.viewportRef?.current
  const up = mode === undefined || mode === 'desktop' || !vp || s.client?.getState() !== 'connected'
  if (s.client && s.clientId != null && unsub && !busy && !lease && !coveredByChat(s, h)) {
    if (up && s.unsubscribeTerminalRef) {
      s.unsubscribeTerminalRef.current(h)
      s.terminalResume?.forget(h)
    } else if (!up && vp) {
      const client = { id: s.clientId, type: 'mobile' as const }
      const req = { terminal: h, client, viewport: vp, claim: true }
      void terminalViewportUpdate.request(s.client, req).catch(() => {})
    }
  }
  if (lease || !s.terminalUnsubsRef?.current.has(h) || busy) {
    s.explicitOpenHandlesRef?.current.add(h)
  }
}
export function consumeDeferredExplicitOpen(
  s: Partial<Sub>,
  h: string,
  wasExplicit: boolean,
  covered: boolean
): boolean {
  if (wasExplicit || covered || !s.explicitOpenHandlesRef?.current.has(h)) {
    return false
  }
  const mode = s.terminalModesRef?.current.get(h)
  if (mode !== undefined && mode !== 'desktop') {
    s.explicitOpenHandlesRef.current.delete(h)
    return false
  }
  s.unsubscribeTerminalRef?.current(h)
  s.terminalResume?.forget(h)
  return true
}
export function clearPendingTerminalSelection(
  s: MobileSessionTerminalListModel,
  nextOpen: boolean | string = false
): void {
  const cur = s.pendingSelectionRef.current
  const launched = nextOpen === true && cur?.kind === 'launched'
  const dropped = launched ? cur.surface.handle : ps.pendingSelectionHandle(cur)
  s.pendingSelectionRef.current = ps.withoutPendingHandle(launched ? null : cur)
  if (nextOpen !== false) {
    setPendingOpenTarget(s, nextOpen === true ? false : nextOpen)
  }
  if (dropped && !s.visibleTerminalHandlesRef?.current.includes(dropped)) {
    s.explicitOpenHandlesRef?.current.delete(dropped)
  }
}
export function applyActiveTabTerminalSelection(
  s: List,
  active: { id: string; type: string; terminal?: string | null },
  followsHost: boolean,
  pendingTabId: string | null,
  unsubscribeTerminal: (handle: string) => void
): void {
  const next =
    active.type === 'terminal' && typeof active.terminal === 'string' ? active.terminal : null
  const awaiting = s.awaitingInitialRouteOpenRef?.current ?? false
  const explicit = !followsHost && (awaiting === true || awaiting === active.id)
  const keep =
    !followsHost && pendingTabId !== null && awaiting === pendingTabId && awaiting !== active.id
  const pendingNext = explicit && active.type === 'terminal' && next === null ? active.id : false
  setPendingOpenTarget(s, keep ? awaiting : pendingNext)
  const prev = s.activeHandleRef?.current ?? null
  const vis = s.visibleTerminalHandlesRef?.current
  if (prev && prev !== next && !keepsTerminalPaneVisible(prev, vis)) {
    unsubscribeTerminal(prev)
  }
  if (s.activeHandleRef) {
    s.activeHandleRef.current = next
  }
  s.setActiveHandle?.(next)
  if (next) {
    s.subscribeToTerminal?.(next, explicit ? { intent: 'user' } : undefined)
  }
}
export function createExplicitOpenIntentTracker(
  handles: Set<string>,
  handle: string,
  covered: boolean,
  isStillCovered?: () => boolean
): ExplicitOpenIntentTracker {
  const had = handles.has(handle)
  const userOpenIntent = !covered && had
  let acked = false
  return {
    userOpenIntent,
    markAcknowledged() {
      if (!acked) {
        acked = true
        if (userOpenIntent || (covered && had && (isStillCovered?.() ?? true))) {
          handles.delete(handle)
        }
      }
    },
    restoreIfUnacknowledged() {
      if (userOpenIntent && !acked) {
        handles.add(handle)
      }
    }
  }
}
export function armMobileTerminalSubscription(s: Sub, h: string, cov: boolean, rec: () => void) {
  s.subscribingHandlesRef.current.add(h)
  s.leaseOnlyHandlesRef.current[cov ? 'add' : 'delete'](h)
  s.terminalModesRef.current.delete(h)
  const seq = (s.subscribeSeqRef.current.get(h) ?? 0) + 1
  s.subscribeSeqRef.current.set(h, seq)
  let lifetime!: ReturnType<typeof createMobileTerminalStreamLifetime>
  const still = () => lifetime.isCurrent() && coveredByChat(s, h)
  const exp = s.explicitOpenHandlesRef.current
  const explicitOpenIntent = createExplicitOpenIntentTracker(exp, h, cov, still)
  const onEnd = () => {
    s.unsubscribeTerminalRef.current(h)
    rec()
    explicitOpenIntent.restoreIfUnacknowledged()
  }
  lifetime = createMobileTerminalStreamLifetime({
    isSubscriptionCurrent: () => s.subscribeSeqRef.current.get(h) === seq,
    currentTerminal: () => s.getTerminalRef(h),
    scheduleDelayedAction: s.scheduleDelayedAction,
    onEnd
  })
  const adoptDisplayMode = terminalDisplayModeAdopter(s.setTerminalModes, h, s.terminalModesRef)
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
