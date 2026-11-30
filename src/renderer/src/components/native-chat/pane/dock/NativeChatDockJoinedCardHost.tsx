import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useNativeChatOrcaStopView } from '../../messages/notices/native-chat-orca-stop-context'
import {
  NativeChatSignInCard,
  type NativeChatSignInCardProps
} from '../../host-access/NativeChatSignInCard'
import { NativeChatUsageLimitCard } from '../../usage/NativeChatUsageLimitCard'
import type {
  JoinedCardFocusSnapshot,
  UsageLimitDockFocusController
} from '../../usage/native-chat-usage-limit-dock-focus'
import {
  finishUsageLimitDockLeave,
  initialUsageLimitDockState,
  nextUsageLimitDockState,
  resolveActiveUsageLimitStop
} from '../../usage/native-chat-usage-limit-dock-state'
import {
  NativeChatDockJoinedCardProvider,
  type NativeChatDockJoinTarget
} from './native-chat-dock-joined-card'

const LEAVE_FALLBACK_MS = 200

export type NativeChatSignInDockView = {
  /** Props for `NativeChatSignInCard` when the dock owns Sign in; null when inactive or owned inline. */
  card: Omit<
    NativeChatSignInCardProps,
    'closing' | 'suppressCloseAutoFocus' | 'portalOwnerId' | 'primaryActionRef'
  > | null
  /** Current visibility owner (`'dock'` vs `'transcript'`) for tracking inline <-> dock swaps. */
  owner: 'dock' | 'transcript'
  /** Optional live-region event (genuine new refusal or explicit failed launch; NEVER unconfirmed). */
  announcement: { id: number; text: string } | null
}

type DockCardKind = 'signIn' | 'usageLimit' | null

/**
 * Unified joined dock card host (`signIn` priority 1 > `usageLimit` priority 2).
 * - Synchronous swaps with zero fade between `signIn <-> usageLimit` and `dock <-> transcript`.
 * - Fade + focus-before-inert + 200ms bounded fallback ONLY on `active -> idle`.
 * - Single polite live region per joined dock host rendering `<span key={event.id}>{event.text}</span>`.
 */
export function NativeChatDockJoinedCardHost({
  messages,
  agentName,
  joinTo,
  scopeKey = 'default',
  isVisible = true,
  rootRef,
  focusController,
  signInDock = null,
  children
}: {
  messages: readonly NativeChatMessage[]
  agentName?: string
  joinTo: NativeChatDockJoinTarget
  scopeKey?: string
  isVisible?: boolean
  rootRef?: React.RefObject<HTMLDivElement | null>
  focusController?: UsageLimitDockFocusController
  signInDock?: NativeChatSignInDockView | null
  children: React.ReactNode
}): React.JSX.Element {
  const view = useNativeChatOrcaStopView()
  const reducedMotion = usePrefersReducedMotion()
  const primaryActionRef = useRef<HTMLButtonElement>(null)

  const activeCut = useMemo(
    () =>
      view.usageLimitCut !== undefined
        ? view.usageLimitCut
        : view.usageLimitTurnItemId !== null
          ? { turnItemId: view.usageLimitTurnItemId }
          : null,
    [view.usageLimitCut, view.usageLimitTurnItemId]
  )
  const currentUsage = useMemo(
    () => resolveActiveUsageLimitStop(messages, activeCut, agentName),
    [messages, activeCut, agentName]
  )
  const actionable = view.usageLimitTurnItemId !== null

  const activeSignInCard = signInDock?.owner === 'dock' ? signInDock.card : null
  const activeKind: DockCardKind =
    activeSignInCard !== null ? 'signIn' : currentUsage !== null ? 'usageLimit' : null

  // Usage-limit state machine (kept current underneath even when preempted by sign-in).
  const [usageState, setUsageState] = useState(() =>
    initialUsageLimitDockState(scopeKey, currentUsage, actionable)
  )
  const nextUsageState = nextUsageLimitDockState(usageState, {
    scopeKey,
    current: currentUsage,
    actionable,
    reducedMotion: reducedMotion || !isVisible || activeSignInCard !== null
  })
  if (nextUsageState !== usageState) {
    setUsageState(nextUsageState)
  }

  // Sign-in leave snapshot (fade ONLY when sign-in clears completely to idle, never on swap).
  const [leavingSignIn, setLeavingSignIn] = useState<{
    scopeKey: string
    card: NonNullable<NativeChatSignInDockView['card']>
  } | null>(null)
  if (
    leavingSignIn &&
    (leavingSignIn.scopeKey !== scopeKey || activeKind !== null || reducedMotion || !isVisible)
  ) {
    setLeavingSignIn(null)
  }

  const prevCommittedRef = useRef<{
    scopeKey: string
    kind: DockCardKind
    owner: 'dock' | 'transcript'
    signInCard: NativeChatSignInDockView['card']
  }>({
    scopeKey,
    kind: activeKind,
    owner: signInDock?.owner ?? 'dock',
    signInCard: activeSignInCard
  })
  const leaveFocusRef = useRef<JoinedCardFocusSnapshot>({ hadOwnership: false, epoch: 0 })

  const showingKind: DockCardKind =
    activeKind ??
    (leavingSignIn !== null ? 'signIn' : nextUsageState.phase === 'leaving' ? 'usageLimit' : null)
  const leaving = activeKind === null && showingKind !== null

  // Apply `inert` ONLY after focus is confirmed outside the card/portal.
  const [inertApplied, setInertApplied] = useState(false)
  if (!leaving && inertApplied) {
    setInertApplied(false)
  }

  useLayoutEffect(() => {
    const prev = prevCommittedRef.current
    const currentOwner = signInDock?.owner ?? 'dock'
    const scopeChanged = prev.scopeKey !== scopeKey
    const kindChanged = prev.kind !== activeKind
    const ownerChanged = prev.owner !== currentOwner

    prevCommittedRef.current = {
      scopeKey,
      kind: activeKind,
      owner: currentOwner,
      signInCard: activeSignInCard
    }

    if (scopeChanged) {
      focusController?.disarm()
      return
    }

    // 1. Synchronous swap between `signIn <-> usageLimit` or `dock <-> transcript`.
    if (
      (kindChanged && prev.kind !== null && activeKind !== null) ||
      (ownerChanged && activeKind === 'signIn')
    ) {
      const captured = focusController?.captureFocusSnapshot()
      if (captured) {
        const scopeRoot = rootRef?.current ?? null
        const preferred =
          activeKind === 'signIn'
            ? primaryActionRef.current
            : (scopeRoot?.querySelector<HTMLElement>(
                '[data-native-chat-usage-card] button:not([disabled]):not([aria-disabled="true"])'
              ) ?? null)
        focusController?.transferFocusAfterSwap(captured, preferred)
      }
      return
    }

    // 2. Synchronous dock -> transcript ownership handoff (no fade): transfer focus to inline Sign in if card held focus.
    if (
      ownerChanged &&
      currentOwner === 'transcript' &&
      prev.kind === 'signIn' &&
      activeKind === null
    ) {
      const captured = focusController?.captureFocusSnapshot()
      if (captured) {
        const inlineBtn =
          rootRef?.current?.querySelector<HTMLElement>('[data-native-chat-inline-sign-in]') ?? null
        focusController?.transferFocusAfterSwap(captured, inlineBtn)
      }
      return
    }

    // 3. `active -> idle` (sign-in cleared completely, not swapped to transcript or usageLimit): start leave fade.
    if (prev.kind === 'signIn' && activeKind === null && !ownerChanged) {
      const captured = focusController?.captureFocusSnapshot() ?? { hadOwnership: false, epoch: 0 }
      leaveFocusRef.current = captured
      const clearOfCard = focusController ? focusController.recoverFocus() : true
      if (!reducedMotion && isVisible && prev.signInCard) {
        setLeavingSignIn({ scopeKey, card: prev.signInCard })
        if (clearOfCard) {
          setInertApplied(true)
        }
      }
      return
    }

    // 4. Usage-limit `active -> leaving` or immediate unmount.
    if (prev.kind === 'usageLimit' && activeKind === null) {
      const captured = focusController?.captureFocusSnapshot() ?? { hadOwnership: false, epoch: 0 }
      leaveFocusRef.current = captured
      const clearOfCard = focusController ? focusController.recoverFocus() : true
      if (nextUsageState.phase === 'leaving' && clearOfCard) {
        setInertApplied(true)
      }
      return
    }

    if (activeKind !== null && !kindChanged) {
      focusController?.disarm()
    }
  }, [
    scopeKey,
    activeKind,
    activeSignInCard,
    signInDock?.owner,
    nextUsageState.phase,
    reducedMotion,
    isVisible,
    rootRef,
    focusController
  ])

  // True dock unmount recovery (kept in ref with empty deps so rerenders never trigger it).
  const focusControllerRef = useRef(focusController)
  useLayoutEffect(() => {
    focusControllerRef.current = focusController
  }, [focusController])
  useLayoutEffect(() => {
    return () => {
      focusControllerRef.current?.recoverFocus()
    }
  }, [])

  // Bounded 200ms fallback timer for `leaving -> idle` with verified focus recovery before removal.
  const finishLeave = useCallback(() => {
    if (focusController && !focusController.completeLeaveRecovery(leaveFocusRef.current)) {
      return
    }
    setLeavingSignIn(null)
    setUsageState((prev) => finishUsageLimitDockLeave(prev))
  }, [focusController])

  useEffect(() => {
    if (!leaving) {
      return undefined
    }
    const timer = setTimeout(finishLeave, LEAVE_FALLBACK_MS)
    return () => clearTimeout(timer)
  }, [leaving, finishLeave])

  // Single polite live region for the joined dock host.
  const [usageSummary, setUsageSummary] = useState<{ id: number; text: string } | null>(null)
  const usageEventSeqRef = useRef(0)
  const lastUsageTextRef = useRef('')
  const handleUsageSummary = useCallback((summary: string) => {
    if (summary === lastUsageTextRef.current) {
      return
    }
    lastUsageTextRef.current = summary
    if (!summary) {
      setUsageSummary(null)
      return
    }
    usageEventSeqRef.current += 1
    setUsageSummary({ id: usageEventSeqRef.current, text: summary })
  }, [])

  useLayoutEffect(() => {
    if (activeKind !== 'usageLimit') {
      lastUsageTextRef.current = ''
      setUsageSummary(null)
    }
  }, [activeKind])

  const liveAnnouncement =
    signInDock?.announcement ?? (activeKind === 'usageLimit' ? usageSummary : null)

  const signInProps = activeSignInCard ?? leavingSignIn?.card ?? null
  const usageStop = showingKind === 'usageLimit' ? nextUsageState.stop : null

  const card = useMemo(() => {
    if (showingKind === 'signIn' && signInProps) {
      return (
        <div
          ref={focusController?.bindCardElement}
          data-native-chat-joined-card-instance={focusController?.instanceId}
          className={
            leaving
              ? 'animate-out fade-out-0 fill-mode-forwards duration-150 motion-reduce:duration-0'
              : undefined
          }
          inert={leaving && inertApplied ? true : undefined}
          onFocus={leaving ? undefined : (event) => focusController?.markCardFocused(event.target)}
          onAnimationEnd={leaving ? finishLeave : undefined}
        >
          <NativeChatSignInCard
            {...signInProps}
            closing={leaving}
            suppressCloseAutoFocus={leaving}
            portalOwnerId={focusController?.instanceId}
            primaryActionRef={primaryActionRef}
          />
        </div>
      )
    }
    if (showingKind === 'usageLimit' && usageStop) {
      return (
        <div
          ref={focusController?.bindCardElement}
          data-native-chat-joined-card-instance={focusController?.instanceId}
          className={
            leaving
              ? 'animate-out fade-out-0 fill-mode-forwards duration-150 motion-reduce:duration-0'
              : undefined
          }
          inert={leaving && inertApplied ? true : undefined}
          onFocus={leaving ? undefined : (event) => focusController?.markCardFocused(event.target)}
          onAnimationEnd={leaving ? finishLeave : undefined}
        >
          <NativeChatUsageLimitCard
            block={usageStop.block}
            failure={usageStop.failure}
            detail={usageStop.detail}
            agentName={agentName}
            actionable={nextUsageState.actionable}
            closing={leaving}
            portalOwnerId={focusController?.instanceId}
            onSummary={handleUsageSummary}
          />
        </div>
      )
    }
    return null
  }, [
    showingKind,
    signInProps,
    usageStop,
    leaving,
    inertApplied,
    agentName,
    nextUsageState.actionable,
    focusController,
    finishLeave,
    handleUsageSummary
  ])

  const joined = useMemo(() => ({ target: joinTo, card }), [joinTo, card])
  return (
    <>
      <p aria-live="polite" className="sr-only">
        {liveAnnouncement ? <span key={liveAnnouncement.id}>{liveAnnouncement.text}</span> : null}
      </p>
      <NativeChatDockJoinedCardProvider value={joined}>{children}</NativeChatDockJoinedCardProvider>
    </>
  )
}
