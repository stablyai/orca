// The approval or question one of a bot's chats waits on, so Needs you can answer it in place.
import { botTarget, type BotOnHost } from '@/lib/bot-hosts'
import { useCallback, useEffect, useRef } from 'react'
import { useStructuredAgentSessionRead } from '../native-chat/session/structured/read/use-structured-agent-session-read'
import { useStructuredAgentSessionMutate } from '../native-chat/session/structured/writes/use-structured-agent-session-mutate'
import { useStructuredPromptResponseHold } from '../native-chat/prompts/use-structured-prompt-response-hold'
import {
  cancelStructuredAgentSessionPrompt,
  respondToStructuredAgentSessionPrompt
} from '../native-chat/prompts/structured-agent-session-prompt-response'
import { runningStructuredAgentSessionTurnId } from '../../../../shared/agent-session/view/structured-agent-session-live-turn'
import { rowsBesideStreamedText } from '../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import {
  pendingStructuredSessionPrompts,
  type StructuredPromptItem
} from '../../../../shared/agent-session/view/structured-agent-session-message-projection'
import type { AgentSessionPromptResponse } from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'

export type BotSessionPrompt = {
  prompt: StructuredPromptItem | null
  /** The chat's journal as read, for a surface that shows what it last said and did. */
  items: readonly AgentJournalRenderItem[]
  respond: (item: StructuredPromptItem, response: AgentSessionPromptResponse) => Promise<unknown>
  /** Skips the card as the chat's Skip does: settles it without an answer (its running turn when
   *  the host can't cancel a card alone). */
  cancel: (item: StructuredPromptItem) => Promise<unknown>
  holds: (item: StructuredPromptItem) => boolean
}

/**
 * Reads the chat as its tab would, without holding its agent or marking it seen: the owner has only
 * glanced at the row. Mounted only for the few rows in Needs you.
 */
export function useBotSessionPrompt(
  bot: BotOnHost,
  sessionId: string,
  options?: {
    /** A reader that shows the chat's reply as it streams (the Bots page's panel); a card that
     *  shows only the prompt leaves it off. */
    showsReplyText?: boolean
  }
): BotSessionPrompt {
  const target = botTarget(bot)
  const read = useStructuredAgentSessionRead({
    sessionId,
    target,
    isVisible: true,
    isViewed: false,
    showsReplyText: options?.showsReplyText ?? false
  })
  const stateRef = useRef(read.state)
  useEffect(() => {
    stateRef.current = read.state
  }, [read.state])
  const { admit } = useStructuredAgentSessionMutate({ sessionId, target, stateRef })
  const respond = useCallback(
    (item: StructuredPromptItem, response: AgentSessionPromptResponse) =>
      respondToStructuredAgentSessionPrompt({ item, response, action: admit() }),
    [admit]
  )
  const cancel = useCallback(
    (item: StructuredPromptItem) => {
      const { items, latestTurn } = stateRef.current
      const turnId = runningStructuredAgentSessionTurnId({
        items: rowsBesideStreamedText(items),
        latestTurn
      })
      return cancelStructuredAgentSessionPrompt(admit(), turnId ?? undefined, {
        itemId: item.itemId,
        expectedRevision: item.revision
      })
    },
    [admit]
  )
  const hold = useStructuredPromptResponseHold(respond)
  const [prompt] = pendingStructuredSessionPrompts({
    journalItems: read.state.items,
    currentRequests: read.state.currentRequests,
    actionablePromptIds: read.state.actionablePromptIds
  })
  return {
    prompt: prompt ?? null,
    items: read.state.items,
    respond: hold.respond,
    cancel,
    holds: hold.holds
  }
}
