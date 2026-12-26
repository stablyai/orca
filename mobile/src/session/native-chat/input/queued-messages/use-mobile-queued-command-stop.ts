import { useLayoutEffect, useMemo, useRef } from 'react'
import { isTuiAgent } from '../../../../../../src/shared/agent-launch/catalog/tui-agent-config'
import { awaitingCurrentRequestsAuthority } from '../../../../../../src/shared/agent-session/requests/agent-session-current-requests'
import {
  offersQueuedCommandStop,
  queuedTaskReview
} from '../../../../../../src/shared/agent-session/view/structured-session-background-tasks-view'
import type { StructuredAgentSessionState } from '../../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import { translate } from '../../../../i18n/mobile-i18n'
import type { MobileQueuedMessageCard } from './mobile-structured-queued-message-cards'
import type { useMobileStructuredQueuedMessageControls } from './use-mobile-structured-queued-message-controls'

export type CommandStopSource = {
  state: StructuredAgentSessionState
  stateRef: { readonly current: StructuredAgentSessionState }
}

/** Puts the chat's ordinary background Stop on the switch its commands hold; the queue is untouched. */
export function useQueuedCommandStop(
  args: Parameters<typeof useMobileStructuredQueuedMessageControls>[0],
  cards: MobileQueuedMessageCard[]
): MobileQueuedMessageCard[] {
  const { chatAgent, mutate, onSendError, sessionKey } = args
  const { state, stateRef } = args.commandStop ?? {}
  const offered =
    state !== undefined &&
    chatAgent === 'codex' &&
    args.enabled &&
    !args.agentWorking &&
    !args.batchPromptOpen &&
    !args.batchStopping &&
    args.queuePause === null &&
    !args.batchTurn?.sendsOut.sending() &&
    !awaitingCurrentRequestsAuthority(state) &&
    offersQueuedCommandStop(state.backgroundTasks)
  const held = offered
    ? cards.find(
        (card) =>
          card.waitsForBackgroundTasks &&
          !card.from &&
          !card.orca &&
          !card.automationRun &&
          !card.itemOwner &&
          isTuiAgent(card.switchesTo)
      )
    : undefined
  const messageId = held?.messageId
  const fence = state?.fence ?? null
  // What a confirmation agrees to; a changed or disconnected chat refuses the answer.
  const key =
    held && fence !== null
      ? JSON.stringify([sessionKey, fence, messageId, chatAgent, held.switchesTo])
      : null
  // Restoring the same chat after a disconnect must not revive its old question.
  const consent = useMemo(() => (key === null ? null : { key }), [key])
  const latest = useRef(consent)
  useLayoutEffect(() => {
    latest.current = consent
    return () => {
      latest.current = null
    }
  }, [consent])
  const roster =
    args.enabled && args.nextWhileMonitoring && !args.queuePause ? state?.backgroundTasks : null
  return useMemo(() => {
    if (consent === null) {
      if (roster && cards.some((card) => card.waitsForBackgroundTasks)) {
        const taskReview = queuedTaskReview(chatAgent, roster)
        if (taskReview) {
          return cards.map((card) =>
            card.waitsForBackgroundTasks ? { ...card, taskReview } : card
          )
        }
      }
      return cards
    }
    const request = async (): Promise<boolean> => {
      // The mutation reads this same fence before it first waits, so it cannot move to a newer runtime.
      if (latest.current !== consent || stateRef?.current.fence !== fence) {
        return false
      }
      const method = 'agentSession.cancel'
      const fields = { turnId: 'background-tasks', scope: 'background-tasks', commandsOnly: true }
      const { status } = await mutate(method, method, fields)
      if (status === 'unknown') {
        onSendError(
          translate(
            'session.useNativeChatStop.stopUnconfirmed',
            'Stop unconfirmed — check chat before retrying'
          )
        )
      }
      return status === 'accepted'
    }
    const stopCommands = { consent, request }
    return cards.map((card) => (card.messageId === messageId ? { ...card, stopCommands } : card))
  }, [cards, chatAgent, consent, fence, messageId, mutate, onSendError, roster, stateRef])
}
