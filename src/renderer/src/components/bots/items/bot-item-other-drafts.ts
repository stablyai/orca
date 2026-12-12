// An ask's Other… words, kept in chat's draft store so a remount hands them back rather than dropping
// them with the card. What is stored, and how, is the shared model's (bot-item-other-drafts).
import { useCallback, useMemo } from 'react'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { BotItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import {
  readBotItemOtherDrafts,
  writeBotItemOtherDrafts
} from '../../../../../shared/bots/bot-item-other-drafts'
import { useNativeChatDraft } from '../../native-chat/drafts/use-native-chat-draft'

const NOT_COMPOSING = (): boolean => false

export function botItemOtherDraftsScope(bot: BotRef, uid: string, askId: string): string {
  return `bot-item-other:${botRefKey(bot)}:${uid}:${askId}`
}

/** One ask's Other… drafts, per question line, written as the owner types. */
export function useBotItemOtherDrafts(
  scopeKey: string,
  shape: BotItemQuestionShape
): { drafts: string[]; setDraft: (index: number, words: string) => void } {
  const { draft, setDraft } = useNativeChatDraft(scopeKey, NOT_COMPOSING)
  const drafts = useMemo(() => readBotItemOtherDrafts(shape, draft), [shape, draft])
  const setLine = useCallback(
    (index: number, words: string) =>
      setDraft((previous) => {
        const next = readBotItemOtherDrafts(shape, previous)
        next[index] = words
        return writeBotItemOtherDrafts(shape, next)
      }),
    [setDraft, shape]
  )
  return { drafts, setDraft: setLine }
}
