import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import {
  isWindowAnimationSuppressed,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { useNativeChatTopoStopView } from '../messages/notices/native-chat-topo-stop-context'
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
  const view = useNativeChatTopoStopView()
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

  // A hidden window suppresses the fade, including an exit already in progress.
  useLayoutEffect(() => {
    if (!leaving) {
      return
    }
    const finishIfHidden = (): void => {
      if (isWindowAnimationSuppressed()) {
        onAnimationEnd()
      }
    }
    finishIfHidden()
    return subscribeWindowParkVisibility(finishIfHidden)
  }, [leaving, onAnimationEnd])

  const card = useMemo(
    () =>
      shown ? (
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
          onAnimationEnd={leaving ? onAnimationEnd : undefined}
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
        </div>
      ) : null,
    [
      shown,
      leaving,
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
