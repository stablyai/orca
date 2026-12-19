import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AgentSessionSendResult } from '../../../../../../src/shared/agent-session/agent-session-wire'
import { translate } from '../../../../i18n/mobile-i18n'
import type { MobileQueuedCardActions } from './mobile-queued-card-actions'
import {
  mobileCardOffersSend,
  mobileWriterRetryBlock,
  type MobileQueuedMessageCard
} from './mobile-structured-queued-message-cards'
import type { useMobileStructuredQueuedMessageControls } from './use-mobile-structured-queued-message-controls'

export type MobileQueuedCardSend = (messageId: string, retryRevision?: string) => Promise<boolean>

type QueueView = Parameters<typeof useMobileStructuredQueuedMessageControls>[0]

export function useMobileQueuedCardSend(
  view: QueueView,
  cards: readonly MobileQueuedMessageCard[],
  resolved: (accepted: boolean) => boolean,
  orderCurrent: boolean
): MobileQueuedCardSend {
  const {
    sessionKey,
    sessionId,
    client,
    enabled,
    chatActive,
    queueCurrent,
    batchStopping,
    agentWorking
  } = view
  const chat = useMemo(() => ({ sessionKey, sessionId }), [sessionKey, sessionId])
  const ready = enabled && chatActive && queueCurrent && orderCurrent && !batchStopping
  // Returning to the same chat after a disconnect must not revive an earlier press.
  const scope = useMemo(
    () => ({ chat, client, ready, agentWorking }),
    [chat, client, ready, agentWorking]
  )
  const current = useRef<{
    scope: typeof scope
    cards: readonly MobileQueuedMessageCard[]
    view: QueueView
    resolved: typeof resolved
  } | null>(null)
  useLayoutEffect(() => {
    current.current = { scope, cards, view, resolved }
    return () => {
      current.current = null
    }
  }, [scope, cards, view, resolved])

  return useCallback(
    async (messageId, retryRevision) => {
      const latest = current.current
      if (!scope.ready || latest?.scope !== scope) {
        return false
      }
      const card = latest.cards.find((candidate) => candidate.messageId === messageId)
      if (!card || !mobileCardOffersSend(card, scope.agentWorking === true)) {
        return false
      }
      if (card.retryRevision !== retryRevision) {
        latest.view.onSendError(
          translate(
            'chat.queuedMessages.retryUnavailable',
            'Refresh the conversation and review this message before retrying.'
          )
        )
        return false
      }
      const fields =
        retryRevision === undefined
          ? { messageId }
          : { messageId, expectedRetryRevision: retryRevision }
      // A disconnect invalidates a press, but the same chat still needs a lost-reply notice.
      const stillHere = () => current.current?.scope.chat === scope.chat
      const result = await latest.view.mutate<AgentSessionSendResult>(
        'agentSession.queuedMessageSend',
        'agentSession.queuedMessageSend',
        fields,
        stillHere
      )
      if (!stillHere()) {
        return false
      }
      if (result.status === 'unknown') {
        latest.view.onSendError(
          translate(
            'session.writeNotice.outcomeUnknown',
            "Orca couldn't confirm what happened. Check the chat."
          )
        )
      }
      return latest.resolved(result.status === 'accepted')
    },
    [scope]
  )
}

export function useMobileQueuedCardMenu(
  cards: readonly MobileQueuedMessageCard[] | undefined,
  run: MobileQueuedCardActions['run'],
  onSend?: MobileQueuedCardSend
) {
  const [opened, setMenu] = useState<{
    card: MobileQueuedMessageCard
    send?: MobileQueuedCardSend
  } | null>(null)
  const menuCard =
    opened && opened.send === onSend
      ? cards?.find(
          (card) =>
            card.messageId === opened.card.messageId &&
            card.state === opened.card.state &&
            card.position === opened.card.position &&
            card.waitsForAgent === opened.card.waitsForAgent &&
            card.retryRevision === opened.card.retryRevision &&
            card.writerRetryBlocked === opened.card.writerRetryBlocked
        )
      : undefined
  if (opened && !menuCard) {
    setMenu(null)
  }
  const setOpened = (card: MobileQueuedMessageCard | null) =>
    setMenu(card ? { card, send: onSend } : null)
  const sendCard = (card: MobileQueuedMessageCard) => {
    if (!onSend || mobileWriterRetryBlock(card)) {
      return
    }
    run(card.messageId, (id) =>
      card.retryRevision === undefined ? onSend(id) : onSend(id, card.retryRevision)
    )
  }
  return { menuCard, setOpened, sendCard }
}
