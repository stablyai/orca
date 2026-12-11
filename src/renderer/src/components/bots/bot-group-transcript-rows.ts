import { useEffect } from 'react'
import type { Bot } from '../../../../shared/bot-types'
import type {
  BotGroup,
  BotGroupMessage,
  BotGroupTurn as Turn
} from '../../../../shared/bots/bot-group'
import type { BotGroupPostedReply } from '../../../../shared/bots/bot-group-schema'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { nativeChatRowCopyText } from '../native-chat/messages/actions/native-chat-message-copy-text'

export type BotGroupReaderTurn = Pick<Turn, 'sessionId' | 'agent'> & { operationIds: string[] }

/** Collects active member sessions and their live operation IDs for `BotGroupSessionReader`. */
export function buildBotGroupReaders(
  group: BotGroup | undefined,
  bots: readonly Bot[],
  loaded: readonly BotGroupMessage[],
  replies: readonly BotGroupPostedReply[] | undefined
): BotGroupReaderTurn[] {
  if (!group) {
    return []
  }
  const bySession = new Map<string, BotGroupReaderTurn>()
  for (const member of group.members) {
    const bot = bots.find(
      (candidate) => candidate.id === member.botId && candidate.hostId === group.hostId
    )
    if (bot) {
      bySession.set(member.sessionId, {
        sessionId: member.sessionId,
        agent: bot.agent,
        operationIds: []
      })
    }
  }
  const trackTurn = (turn: Turn): void => {
    if (turn.revoked || turn.frozenItems || turn.error !== undefined) {
      return
    }
    const existing = bySession.get(turn.sessionId)
    if (existing) {
      if (!existing.operationIds.includes(turn.operationId)) {
        existing.operationIds.push(turn.operationId)
      }
    } else {
      bySession.set(turn.sessionId, {
        sessionId: turn.sessionId,
        agent: turn.agent,
        operationIds: [turn.operationId]
      })
    }
  }
  for (const message of loaded) {
    for (const turn of message.turns) {
      trackTurn(turn)
    }
  }
  for (const posted of replies ?? []) {
    trackTurn(posted.turn)
  }
  return [...bySession.values()]
}

/** The rows a room draws, by owner (each turn, and the room's own posts), so the shared chat menu
 *  copies any of them as a chat tab copies its rows. */
export class BotGroupTranscriptRows {
  private readonly byOwner = new Map<string, readonly NativeChatMessage[]>()

  set(owner: string, messages: readonly NativeChatMessage[]): () => void {
    this.byOwner.set(owner, messages)
    return () => {
      if (this.byOwner.get(owner) === messages) {
        this.byOwner.delete(owner)
      }
    }
  }

  messageCopyText = (messageId: string): string | null => {
    for (const messages of this.byOwner.values()) {
      const message = messages.find((entry) => entry.id === messageId)
      if (message) {
        return nativeChatRowCopyText(message)
      }
    }
    return null
  }
}

export function useBotGroupTranscriptRows(
  rows: BotGroupTranscriptRows,
  owner: string,
  messages: readonly NativeChatMessage[]
): void {
  useEffect(() => rows.set(owner, messages), [rows, owner, messages])
}
