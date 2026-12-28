import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { Collapse } from '@/components/ui/collapse'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useNativeChatOrcaStopView } from '../messages/notices/native-chat-orca-stop-context'
import {
  NativeChatDockJoinedCardProvider,
  type NativeChatDockJoinTarget
} from '../pane/dock/native-chat-dock-joined-card'
import { NativeChatUsageLimitCard } from './NativeChatUsageLimitCard'
import type { UsageLimitDockFocusController } from './native-chat-usage-limit-dock-focus'
import {
  finishUsageLimitDockLeave,
  initialUsageLimitDockState,
  nativeChatUsageLimitDockCut,
  nextUsageLimitDockState,
  resolveActiveUsageLimitStop
} from './native-chat-usage-limit-dock-state'

/** The dock's usage-limit card: joined on top of the dock's last box while the chat is stopped on
 *  its limit, fading once the chat is confirmed resumed, with the dock's one polite live region for
 *  it. The live region mounts initially empty and updates only on active stop transitions so a
 *  screen reader hears each meaningful state change once. */
export function NativeChatUsageLimitDock({
  messages,
  agentName,
  model,
  joinTo,
  scopeKey = 'default',
  focusController,
  children
}: {
  messages: readonly NativeChatMessage[]
  agentName?: string
  /** The chat's current model, which names a per-model limit. */
  model?: string
  joinTo: NativeChatDockJoinTarget
  /** Identifies the chat scope (`host:session:epoch`); changes clear any fading snapshot immediately. */
  scopeKey?: string
  focusController?: UsageLimitDockFocusController
  children: React.ReactNode
}): React.JSX.Element {
  const view = useNativeChatOrcaStopView()
  const reducedMotion = usePrefersReducedMotion()
  // The journal cut stays non-null across sending/blocked, so the card keeps its place meanwhile.
  const { usageLimitCut, usageLimitTurnItemId } = view
  const activeCut = useMemo(
    () => nativeChatUsageLimitDockCut({ usageLimitCut, usageLimitTurnItemId }),
    [usageLimitCut, usageLimitTurnItemId]
  )
  const current = useMemo(
    () => resolveActiveUsageLimitStop(messages, activeCut, agentName),
    [messages, activeCut, agentName]
  )
  const actionable = usageLimitTurnItemId !== null

  const [dockState, setDockState] = useState(() =>
    initialUsageLimitDockState(scopeKey, current, actionable)
  )
  const nextState = nextUsageLimitDockState(dockState, {
    scopeKey,
    current,
    actionable,
    reducedMotion
  })
  if (nextState !== dockState) {
    setDockState(nextState)
  }

  const leaving = nextState.phase === 'leaving'
  const shown = nextState.stop
  // Animate live arrivals after an idle render, but keep already-active chats static on mount or scope switch.
  const [arrivalState, setArrivalState] = useState({
    scopeKey,
    hadStop: shown !== null,
    animateArrival: false
  })
  if (arrivalState.scopeKey !== scopeKey) {
    setArrivalState({ scopeKey, hadStop: shown !== null, animateArrival: false })
  } else if (shown !== null && !arrivalState.hadStop) {
    setArrivalState({ scopeKey, hadStop: true, animateArrival: true })
  } else if (shown === null && arrivalState.hadStop) {
    setArrivalState({ scopeKey, hadStop: false, animateArrival: false })
  }
  const animateArrival = arrivalState.animateArrival
  // Apply `inert` only after focus has left the card/portal so a focused subtree is never inerted.
  const [inertApplied, setInertApplied] = useState(false)
  if (!leaving && inertApplied) {
    setInertApplied(false)
  }

  const prevShownRef = useRef(shown !== null)
  const prevPhaseRef = useRef(nextState.phase)
  useLayoutEffect(() => {
    const wasShown = prevShownRef.current
    const prevPhase = prevPhaseRef.current
    prevShownRef.current = shown !== null
    prevPhaseRef.current = nextState.phase
    if (nextState.phase === 'active') {
      focusController?.disarm()
      return
    }
    if ((wasShown && shown === null) || (prevPhase === 'active' && nextState.phase === 'leaving')) {
      const clearOfCard = focusController ? focusController.recoverFocus() : true
      if (nextState.phase === 'leaving' && clearOfCard) {
        setInertApplied(true)
      }
    }
  }, [shown, nextState.phase, focusController])

  // If the entire dock unmounts while this card held focus (e.g. fatal read failure), recover focus.
  // Kept in a ref with empty deps so ordinary parent rerenders never trigger unmount recovery.
  const focusControllerRef = useRef(focusController)
  useLayoutEffect(() => {
    focusControllerRef.current = focusController
  }, [focusController])
  useLayoutEffect(() => {
    return () => {
      focusControllerRef.current?.recoverFocus()
    }
  }, [])

  // Single polite live region: starts empty on initial mount so mount-time text is announced on commit.
  const [liveSummary, setLiveSummary] = useState('')
  const handleSummary = useCallback((summary: string) => {
    setLiveSummary(summary)
  }, [])
  useLayoutEffect(() => {
    if (nextState.phase !== 'active') {
      setLiveSummary('')
    }
  }, [nextState.phase])

  const onAnimationEnd = useCallback(() => {
    setDockState((prev) => finishUsageLimitDockLeave(prev))
  }, [])

  const card = useMemo(
    () =>
      shown ? (
        <UsageLimitDockCard
          open={!leaving}
          animateOnMount={animateArrival}
          leaving={leaving}
          inertApplied={inertApplied}
          focusController={focusController}
          onLeaveEnd={onAnimationEnd}
        >
          <NativeChatUsageLimitCard
            block={shown.block}
            failure={shown.failure}
            detail={shown.detail}
            agentName={agentName}
            model={model}
            actionable={nextState.actionable}
            closing={leaving}
            portalOwnerId={focusController?.instanceId}
            onSummary={handleSummary}
          />
        </UsageLimitDockCard>
      ) : null,
    [
      shown,
      leaving,
      animateArrival,
      inertApplied,
      agentName,
      model,
      nextState.actionable,
      focusController,
      onAnimationEnd,
      handleSummary
    ]
  )
  const joined = useMemo(() => ({ target: joinTo, card }), [joinTo, card])
  return (
    <>
      <p aria-live="polite" className="sr-only">
        {nextState.phase === 'active' ? liveSummary : ''}
      </p>
      <NativeChatDockJoinedCardProvider value={joined}>{children}</NativeChatDockJoinedCardProvider>
    </>
  )
}

function UsageLimitDockCard({
  open,
  animateOnMount,
  leaving,
  inertApplied,
  focusController,
  onLeaveEnd,
  children
}: {
  open: boolean
  animateOnMount: boolean
  leaving: boolean
  inertApplied: boolean
  focusController?: UsageLimitDockFocusController
  onLeaveEnd: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const [ready, setReady] = useState(!animateOnMount)
  useLayoutEffect(() => {
    if (!ready) {
      setReady(true)
    }
  }, [ready])
  useEffect(() => {
    if (!leaving) {
      return
    }
    const timer = window.setTimeout(onLeaveEnd, 220)
    return () => window.clearTimeout(timer)
  }, [leaving, onLeaveEnd])
  return (
    <div
      ref={focusController?.bindCardElement}
      data-native-chat-joined-card-instance={focusController?.instanceId}
      inert={leaving && inertApplied ? true : undefined}
      onFocus={leaving ? undefined : (event) => focusController?.markCardFocused(event.target)}
      onAnimationEnd={
        leaving
          ? (event) => {
              if (event.animationName === 'collapsible-up') {
                onLeaveEnd()
              }
            }
          : undefined
      }
    >
      <Collapse open={open && ready}>{children}</Collapse>
    </div>
  )
}
