import { useMemo } from 'react'
import type { StructuredAgentSessionState } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { NativeChatLiveTurnIndicator } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import { isStructuredAgentSessionThinking } from '#shared/agent-session/view/structured-agent-session-live-turn'
import { selectStructuredAgentTurnActivity } from '#shared/native-chat/transcript/turns/native-chat-turn-activity'
import { agentStopDisplayStatus } from '#shared/agent-status/lifecycle/agent-stop-display-status'
import { mobileStructuredSendQueues } from '../../composer/delivery/mobile-structured-send-queue-rule'
import {
  nativeChatSendFollowUp,
  type NativeChatSendFollowUp
} from '#shared/native-chat/input/composer/native-chat-follow-up-behavior'

export function useMobileStructuredTurnIndicator(input: {
  state: StructuredAgentSessionState
  agent: string | null | undefined
  turnId: string | null
  isWorking: boolean
  /** Desktop holds Stop on whether it can stop, which covers a send still in flight. */
  canStop: boolean
  hostStopping: boolean
  stopPressed: boolean
  queueCapable: boolean
  queueFollowUps: boolean
  /** The send's own working test counts a queued card about to send. */
  queueSendsNext: boolean
  /** True when a cross-agent switch is staged; forces queue and hides Steer/alternate choice. */
  switchesAgent?: boolean
}): NativeChatLiveTurnIndicator & {
  stopping: boolean
  sendFollowUp?: NativeChatSendFollowUp
} {
  const { state, agent, turnId, hostStopping, stopPressed, queueCapable, queueFollowUps } = input
  const retryHostClock = state.activity?.retry?.retryAt !== undefined ? state.hostClock : null
  const thinking = isStructuredAgentSessionThinking(state)
  const turnActivity = useMemo(
    () =>
      selectStructuredAgentTurnActivity(
        { items: state.items, latestTurn: state.latestTurn },
        agent,
        turnId,
        state.activity,
        retryHostClock,
        () => thinking
      ),
    [agent, retryHostClock, state.items, state.latestTurn, thinking, turnId, state.activity]
  )
  const activityText = turnActivity?.text ?? null
  const retry = turnActivity?.retry ?? null
  const working = input.isWorking || input.canStop
  const stopping = agentStopDisplayStatus({ working, hostStopping, stopPressed }) === 'stopping'
  const stopRequestInFlight = working && stopPressed
  const afterStop = stopping
    ? queueCapable &&
      (input.switchesAgent === true ||
        mobileStructuredSendQueues(queueCapable, queueFollowUps, state))
      ? ('queue' as const)
      : ('send' as const)
    : undefined
  const isWorking = input.isWorking || input.queueSendsNext
  const sendFollowUp =
    queueCapable && working && !stopping
      ? nativeChatSendFollowUp((alternate) =>
          input.switchesAgent === true
            ? true
            : mobileStructuredSendQueues(queueCapable, queueFollowUps, state, {
                alternate,
                isWorking,
                stopping
              })
        )
      : null
  const followUpAction = sendFollowUp?.action
  const followUpOffersChoice = sendFollowUp?.offersChoice === true
  return useMemo(
    () => ({
      thinking,
      activityText,
      ...(retry ? { retry } : {}),
      stopping,
      stopRequestInFlight,
      ...(followUpAction
        ? { sendFollowUp: { action: followUpAction, offersChoice: followUpOffersChoice } }
        : {}),
      ...(afterStop ? { afterStop } : {})
    }),
    [
      thinking,
      activityText,
      retry,
      stopping,
      stopRequestInFlight,
      followUpAction,
      followUpOffersChoice,
      afterStop
    ]
  )
}
