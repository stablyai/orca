import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { isTerminalSubscribedAck } from '../../../transport/rpc/rpc-client-terminal-subscription'
import { isTerminalCoveredByNativeChat } from '../../../session/native-chat/conversation/mobile-native-chat-terminal-stream'
import * as ps from '../../../session/tabs/pending-session-selection'
import {
  keepsTerminalPaneVisible,
  type TerminalRowHandles
} from '../pane-layout/mobile-terminal-pane-layout'
import type { MobileSessionTerminalListModel } from '../inventory/use-mobile-session-terminal-list'
import type { MobileSessionTerminalSubscriptionFoundationModel } from './use-mobile-session-terminal-subscription-foundation'
import type { TerminalWebViewHandle } from '../../webview/terminal-webview-contract'
import { terminalViewportUpdate } from '../../host-operations/mobile-terminal-operations'
import { terminalDisplayModeAdopter } from './terminal-stream-layout'
type Sub = MobileSessionTerminalSubscriptionFoundationModel
type Opts = MobileTerminalSubscribeOptions
type SubFn = (handle: string, options?: Opts) => void
type ListModel = MobileSessionTerminalListModel
type Vp = { cols: number; rows: number }
type Tab = { id: string; type: string; terminal?: string | null }
type Flag = () => boolean
export type MobileTerminalSubscribeOptions = { intent?: 'user' }
export type MobileTerminalUnsubscribeOptions = { preserveExplicitOpen?: boolean }
export type ExplicitOpenIntentTracker = ReturnType<typeof createExplicitOpenIntentTracker>
const claims = new WeakMap<Set<string>, Map<string, number>>()
const setClaim = (exp: Set<string> | undefined, h: string, on: boolean) => {
  const m = exp ? (claims.get(exp) ?? new Map<string, number>()) : null
  const tok = m ? Math.abs(m.get(h) ?? 0) + 1 : 0
  return exp && m ? (claims.set(exp, m.set(h, on ? tok : -tok)), tok) : 0
}
export const hasPendingViewportClaim = (exp: Set<string>, h: string) =>
  (claims.get(exp)?.get(h) ?? 0) > 0
const coveredByChat = (s: Partial<Sub>, h: string) =>
  !!s.showNativeChatRef &&
  !!s.activeHandleRef &&
  isTerminalCoveredByNativeChat(s.showNativeChatRef.current, s.activeHandleRef.current, h)
export const setPendingOpenTarget = (s: Partial<Sub>, v: boolean | string) => {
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
  if (s.awaitingInitialRouteOpenRef?.current === true) {
    const [h, t] = [s.activeHandleRef?.current, s.activeSessionTabTypeRef?.current]
    if (h) {
      subscribe(h, { intent: 'user' })
    } else if (t !== null) {
      s.awaitingInitialRouteOpenRef.current =
        t === 'terminal' ? (s.activeSessionTabIdRef?.current ?? true) : false
    }
  }
}
async function claimViewport(s: Partial<Sub>, h: string, vp: Vp, resub?: SubFn) {
  const [rpc, id, exp] = [s.client, s.clientId, s.explicitOpenHandlesRef?.current]
  if (rpc && id != null) {
    const [seq, tok] = [s.subscribeSeqRef?.current.get(h), setClaim(exp, h, true)]
    exp?.add(h)
    const req = { terminal: h, client: { id, type: 'mobile' as const }, viewport: vp, claim: true }
    const ok = await terminalViewportUpdate.request(rpc, req).then(
      (r) => terminalViewportUpdate.interpret(r)?.updated === true,
      () => false
    )
    const m = exp ? claims.get(exp) : undefined
    if (m && m.get(h) !== tok) {
      return
    }
    m?.set(h, -tok)
    if ((s.clientRef ? s.clientRef.current : s.client) === rpc) {
      const same = s.subscribeSeqRef?.current.get(h) === seq
      const stale = s.visibleTerminalHandlesRef && !preservesExplicitOpenOnRelease(s, h)
      if (stale || coveredByChat(s, h) || (ok && same)) {
        exp?.delete(h)
      } else if (!ok && same && s.terminalUnsubsRef?.current.has(h)) {
        s.unsubscribeTerminalRef?.current(h, { preserveExplicitOpen: true })
        s.terminalResume?.forget(h)
        exp?.add(h)
        resub?.(h)
      }
    }
  }
}
export function noteExplicitTerminalOpen(s: Partial<Sub>, h: string, opts?: Opts, resub?: SubFn) {
  if (opts?.intent === 'user') {
    setPendingOpenTarget(s, false)
    const unsub = s.terminalUnsubsRef?.current.has(h) ?? false
    const busy = s.subscribingHandlesRef?.current.has(h) ?? false
    const lease = s.leaseOnlyHandlesRef?.current.has(h) ?? false
    const [mode, exp] = [s.terminalModesRef?.current.get(h), s.explicitOpenHandlesRef?.current]
    const vp = s.getTerminalPaneViewport?.(h).viewportRef.current ?? s.viewportRef?.current
    const up = !mode || mode === 'desktop' || !vp || s.client?.getState() !== 'connected'
    if (s.client && s.clientId != null && unsub && !busy && !lease && !coveredByChat(s, h)) {
      if (up && s.unsubscribeTerminalRef) {
        setClaim(exp, h, false)
        s.unsubscribeTerminalRef.current(h)
        s.terminalResume?.forget(h)
      } else if (!up && vp) {
        void claimViewport(s, h, vp, resub)
      }
    }
    if (lease || !s.terminalUnsubsRef?.current.has(h) || busy) {
      exp?.add(h)
    }
  }
}
export function consumeDeferredExplicitOpen(s: Partial<Sub>, h: string, exp: boolean, c: boolean) {
  if (exp || c || !s.explicitOpenHandlesRef?.current.has(h)) {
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
export function clearPendingTerminalSelection(s: ListModel, next: boolean | string = false) {
  const cur = s.pendingSelectionRef.current
  const launched = next === true && cur?.kind === 'launched'
  const dropped = launched ? cur.surface.handle : ps.pendingSelectionHandle(cur)
  s.pendingSelectionRef.current = ps.withoutPendingHandle(launched ? null : cur)
  if (next !== false) {
    setPendingOpenTarget(s, next === true ? false : next)
  }
  if (dropped && !s.visibleTerminalHandlesRef?.current.includes(dropped)) {
    s.explicitOpenHandlesRef?.current.delete(dropped)
  }
}
export function applyActiveTabTerminalSelection(
  s: Partial<ListModel>,
  active: Tab,
  follows: boolean,
  pendingId: string | null,
  unsub: (h: string) => void
): void {
  const next =
    active.type === 'terminal' && typeof active.terminal === 'string' ? active.terminal : null
  const aw = s.awaitingInitialRouteOpenRef?.current ?? false
  const explicit = !follows && (aw === true || aw === active.id)
  const keep = !follows && pendingId !== null && aw === pendingId && aw !== active.id
  const pendingNext = explicit && active.type === 'terminal' && !next ? active.id : false
  setPendingOpenTarget(s, keep ? aw : pendingNext)
  setActiveTerminalHandle(s, next, unsub)
  // Wait for React to select the chat before any warm terminal can claim a viewport.
  if (next && !s.nativeChatController?.isTabChatView(active.id)) {
    s.subscribeToTerminal?.(next, explicit ? { intent: 'user' } : undefined)
  }
}
function setActiveTerminalHandle(
  s: Partial<ListModel>,
  next: string | null,
  unsub: (h: string) => void
) {
  const prev = s.activeHandleRef?.current ?? null
  if (
    prev &&
    prev !== next &&
    !keepsTerminalPaneVisible(prev, s.visibleTerminalHandlesRef?.current)
  ) {
    unsub(prev)
  }
  if (s.activeHandleRef) {
    s.activeHandleRef.current = next
  }
  s.setActiveHandle?.(next)
}
// Call only for an authoritative empty strip: a pick the host's previous strip listed has exited and must not hold the dead pane.
// Host rows, not the phone's strip: creates place their tab locally before the host lists it.
export function dropExitedTerminalPick(s: ListModel, hostRows: TerminalRowHandles) {
  const h = ps.pendingSelectionHandle(s.pendingSelectionRef.current)
  if (h && [...hostRows.values()].includes(h)) {
    clearPendingTerminalSelection(s)
  }
}
// Call only for an authoritative strip that selects nothing: drop the exited terminal unless a create or launch still awaits its tab.
export function releaseUnlistedActiveTerminal(
  s: ListModel,
  arrived: ps.PendingSessionSelection | null,
  unsub: (h: string) => void
): void {
  const prev = s.activeHandleRef.current
  if (!prev || s.pendingSelectionRef.current || ps.pendingSelectionWantsHandle(arrived, prev)) {
    return
  }
  setActiveTerminalHandle(s, null, unsub)
}
export function createExplicitOpenIntentTracker(
  set: Set<string>,
  h: string,
  cov: boolean,
  f?: Flag
) {
  const [had, userOpenIntent] = [set.has(h), !cov && set.has(h)]
  let acked = false
  return {
    userOpenIntent,
    markAcknowledged() {
      if (!acked && ((acked = true), userOpenIntent || (cov && had && (f?.() ?? true)))) {
        set.delete(h)
      }
    },
    restoreIfUnacknowledged() {
      if (userOpenIntent && !acked) {
        set.add(h)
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
  const exp = s.explicitOpenHandlesRef.current
  setClaim(exp, h, false)
  const still = () => lifetime.isCurrent() && coveredByChat(s, h)
  const explicitOpenIntent = createExplicitOpenIntentTracker(exp, h, cov, still)
  lifetime = createMobileTerminalStreamLifetime({
    isSubscriptionCurrent: () => s.subscribeSeqRef.current.get(h) === seq,
    currentTerminal: () => s.getTerminalRef(h),
    scheduleDelayedAction: s.scheduleDelayedAction,
    onEnd: () => {
      s.unsubscribeTerminalRef.current(h)
      rec()
      explicitOpenIntent.restoreIfUnacknowledged()
    }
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
