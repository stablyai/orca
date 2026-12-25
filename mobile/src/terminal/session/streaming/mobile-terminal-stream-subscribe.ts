import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { isTerminalSubscribedAck } from '../../../transport/rpc/rpc-client-terminal-subscription'
import { isTerminalCoveredByNativeChat } from '../../../session/native-chat/conversation/mobile-native-chat-terminal-stream'
import * as ps from '../../../session/tabs/pending-session-selection'
import {
  keepsTerminalPaneVisible,
  type TerminalRowHandles
} from '../pane-layout/mobile-terminal-pane-layout'
import type * as scopes from './mobile-terminal-stream-scopes'
import { createMobileTerminalStreamLifetime } from './mobile-terminal-stream-lifetime'
import { terminalViewportUpdate } from '../../host-operations/mobile-terminal-operations'
import { terminalDisplayModeAdopter } from './terminal-stream-layout'
type OpenScope = scopes.ExplicitTerminalOpenScope
type ArmScope = scopes.TerminalSubscriptionArmScope
type SelectionScope = scopes.PendingTerminalSelectionScope
type Opts = MobileTerminalSubscribeOptions
type SubFn = (handle: string, options?: Opts) => void
type Vp = { cols: number; rows: number }
type Tab = { id: string; type: string; terminal?: string | null }
type Flag = () => boolean
export type MobileTerminalSubscribeOptions = { intent?: 'user' }
export type MobileTerminalUnsubscribeOptions = { preserveExplicitOpen?: boolean }
export type ExplicitOpenIntentTracker = ReturnType<typeof createExplicitOpenIntentTracker>
const claims = new WeakMap<Set<string>, Map<string, number>>()
const setClaim = (exp: Set<string>, h: string, on: boolean) => {
  const m = claims.get(exp) ?? new Map<string, number>()
  const tok = Math.abs(m.get(h) ?? 0) + 1
  claims.set(exp, m.set(h, on ? tok : -tok))
  return tok
}
export const hasPendingViewportClaim = (exp: Set<string>, h: string) =>
  (claims.get(exp)?.get(h) ?? 0) > 0
const coveredByChat = ({ nativeChat, selection }: scopes.ChatCoverScope, h: string) =>
  isTerminalCoveredByNativeChat(
    nativeChat.showNativeChatRef.current,
    selection.activeHandleRef.current,
    h
  )
export const setPendingOpenTarget = (
  { awaitingInitialRouteOpenRef }: scopes.OpenTarget,
  v: boolean | string
) => {
  awaitingInitialRouteOpenRef.current = v
}
export const preservesExplicitOpenOnRelease = (
  { panes, selection }: scopes.HeldOpenScope,
  h: string
) =>
  panes.visibleTerminalHandlesRef.current.includes(h) ||
  ps.pendingSelectionWantsHandle(selection.pendingSelectionRef.current, h)
export function applyPendingRouteOpen(
  { tabState, selection, subscriptions }: scopes.RouteOpenScope,
  subscribe: SubFn
): void {
  const { awaitingInitialRouteOpenRef } = subscriptions
  if (awaitingInitialRouteOpenRef.current === true) {
    const [h, t] = [selection.activeHandleRef.current, selection.activeSessionTabTypeRef.current]
    if (h) {
      subscribe(h, { intent: 'user' })
    } else if (t !== null) {
      awaitingInitialRouteOpenRef.current =
        t === 'terminal' ? (tabState.activeSessionTabIdRef.current ?? true) : false
    }
  }
}
async function claimViewport(s: OpenScope, h: string, vp: Vp, resub?: SubFn) {
  const { subscribeSeqRef, terminalUnsubsRef, explicitOpenHandlesRef } = s.streams
  const { client: rpc, clientId: id } = s.connection
  const exp = explicitOpenHandlesRef.current
  if (rpc && id != null) {
    const [seq, tok] = [subscribeSeqRef.current.get(h), setClaim(exp, h, true)]
    exp.add(h)
    const req = { terminal: h, client: { id, type: 'mobile' as const }, viewport: vp, claim: true }
    const ok = await terminalViewportUpdate.request(rpc, req).then(
      (r) => terminalViewportUpdate.interpret(r)?.updated === true,
      () => false
    )
    const m = claims.get(exp)
    if (m && m.get(h) !== tok) {
      return
    }
    m?.set(h, -tok)
    if (s.connectionRefs.clientRef.current === rpc) {
      const same = subscribeSeqRef.current.get(h) === seq
      const stale = !preservesExplicitOpenOnRelease(s, h)
      if (stale || coveredByChat(s, h) || (ok && same)) {
        exp.delete(h)
      } else if (!ok && same && terminalUnsubsRef.current.has(h)) {
        s.subscriptions.unsubscribeTerminalRef.current(h, { preserveExplicitOpen: true })
        s.subscriptions.terminalResume.forget(h)
        exp.add(h)
        resub?.(h)
      }
    }
  }
}
export function noteExplicitTerminalOpen(s: OpenScope, h: string, opts?: Opts, resub?: SubFn) {
  if (opts?.intent === 'user') {
    const { client, clientId } = s.connection
    const { terminalUnsubsRef, explicitOpenHandlesRef } = s.streams
    const { terminalModesRef, terminalResume, unsubscribeTerminalRef } = s.subscriptions
    setPendingOpenTarget(s.subscriptions, false)
    const unsub = terminalUnsubsRef.current.has(h)
    const busy = s.streams.subscribingHandlesRef.current.has(h)
    const lease = s.streams.leaseOnlyHandlesRef.current.has(h)
    const [mode, exp] = [terminalModesRef.current.get(h), explicitOpenHandlesRef.current]
    const vp = s.panes.getTerminalPaneViewport(h).viewportRef.current ?? s.panes.viewportRef.current
    const up = !mode || mode === 'desktop' || !vp || client?.getState() !== 'connected'
    if (client && clientId != null && unsub && !busy && !lease && !coveredByChat(s, h)) {
      if (up) {
        setClaim(exp, h, false)
        unsubscribeTerminalRef.current(h)
        terminalResume.forget(h)
      } else {
        void claimViewport(s, h, vp, resub)
      }
    }
    if (lease || !terminalUnsubsRef.current.has(h) || busy) {
      exp.add(h)
    }
  }
}
export function consumeDeferredExplicitOpen(
  { streams, subscriptions }: Pick<OpenScope, 'streams' | 'subscriptions'>,
  h: string,
  exp: boolean,
  c: boolean
) {
  const { explicitOpenHandlesRef } = streams
  if (exp || c || !explicitOpenHandlesRef.current.has(h)) {
    return false
  }
  const mode = subscriptions.terminalModesRef.current.get(h)
  if (mode !== undefined && mode !== 'desktop') {
    explicitOpenHandlesRef.current.delete(h)
    return false
  }
  subscriptions.unsubscribeTerminalRef.current(h)
  subscriptions.terminalResume.forget(h)
  return true
}
export function clearPendingTerminalSelection(
  { panes, streams, selection, subscriptions }: SelectionScope,
  next: boolean | string = false
) {
  const { pendingSelectionRef } = selection
  const cur = pendingSelectionRef.current
  const launched = next === true && cur?.kind === 'launched'
  const dropped = launched ? cur.surface.handle : ps.pendingSelectionHandle(cur)
  pendingSelectionRef.current = ps.withoutPendingHandle(launched ? null : cur)
  if (next !== false) {
    setPendingOpenTarget(subscriptions, next === true ? false : next)
  }
  if (dropped && !panes.visibleTerminalHandlesRef.current.includes(dropped)) {
    streams.explicitOpenHandlesRef.current.delete(dropped)
  }
}
export function applyActiveTabTerminalSelection(
  s: scopes.ActiveTabSelectionScope,
  active: Tab,
  follows: boolean,
  pendingId: string | null,
  unsub: (h: string) => void
): void {
  const next =
    active.type === 'terminal' && typeof active.terminal === 'string' ? active.terminal : null
  const aw = s.subscriptions.awaitingInitialRouteOpenRef.current
  const explicit = !follows && (aw === true || aw === active.id)
  const keep = !follows && pendingId !== null && aw === pendingId && aw !== active.id
  const pendingNext = explicit && active.type === 'terminal' && !next ? active.id : false
  setPendingOpenTarget(s.subscriptions, keep ? aw : pendingNext)
  setActiveTerminalHandle(s, next, unsub)
  if (next) {
    s.terminalSubscriber.subscribeToTerminal(next, explicit ? { intent: 'user' } : undefined)
  }
}
function setActiveTerminalHandle(
  { tabState, panes, selection }: scopes.ActiveTerminalScope,
  next: string | null,
  unsub: (h: string) => void
) {
  const prev = selection.activeHandleRef.current
  if (
    prev &&
    prev !== next &&
    !keepsTerminalPaneVisible(prev, panes.visibleTerminalHandlesRef.current)
  ) {
    unsub(prev)
  }
  selection.activeHandleRef.current = next
  tabState.setActiveHandle(next)
}
// Call only for an authoritative empty strip: a pick the host's previous strip listed has exited and must not hold the dead pane.
// Host rows, not the phone's strip: creates place their tab locally before the host lists it.
export function dropExitedTerminalPick(s: SelectionScope, hostRows: TerminalRowHandles) {
  const h = ps.pendingSelectionHandle(s.selection.pendingSelectionRef.current)
  if (h && [...hostRows.values()].includes(h)) {
    clearPendingTerminalSelection(s)
  }
}
// Call only for an authoritative strip that selects nothing: drop the exited terminal unless a create or launch still awaits its tab.
export function releaseUnlistedActiveTerminal(
  s: scopes.ActiveTerminalScope,
  arrived: ps.PendingSessionSelection | null,
  unsub: (h: string) => void
): void {
  const { activeHandleRef, pendingSelectionRef } = s.selection
  const prev = activeHandleRef.current
  if (!prev || pendingSelectionRef.current || ps.pendingSelectionWantsHandle(arrived, prev)) {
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
export function armMobileTerminalSubscription(
  s: ArmScope,
  h: string,
  cov: boolean,
  rec: () => void
) {
  const { subscribeSeqRef, subscribingHandlesRef, leaseOnlyHandlesRef } = s.streams
  const { terminalModesRef, getTerminalRef, unsubscribeTerminalRef } = s.subscriptions
  subscribingHandlesRef.current.add(h)
  leaseOnlyHandlesRef.current[cov ? 'add' : 'delete'](h)
  terminalModesRef.current.delete(h)
  const seq = (subscribeSeqRef.current.get(h) ?? 0) + 1
  subscribeSeqRef.current.set(h, seq)
  let lifetime!: ReturnType<typeof createMobileTerminalStreamLifetime>
  const exp = s.streams.explicitOpenHandlesRef.current
  setClaim(exp, h, false)
  const still = () => lifetime.isCurrent() && coveredByChat(s, h)
  const explicitOpenIntent = createExplicitOpenIntentTracker(exp, h, cov, still)
  lifetime = createMobileTerminalStreamLifetime({
    isSubscriptionCurrent: () => subscribeSeqRef.current.get(h) === seq,
    currentTerminal: () => getTerminalRef(h),
    scheduleDelayedAction: s.feedback.scheduleDelayedAction,
    onEnd: () => {
      unsubscribeTerminalRef.current(h)
      rec()
      explicitOpenIntent.restoreIfUnacknowledged()
    }
  })
  const adoptDisplayMode = terminalDisplayModeAdopter(
    s.terminalState.setTerminalModes,
    h,
    terminalModesRef
  )
  return { seq, explicitOpenIntent, lifetime, adoptDisplayMode }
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
