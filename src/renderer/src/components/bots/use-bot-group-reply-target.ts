import { useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup, BotGroupDisplayPlacement } from '../../../../shared/bots/bot-group'
import { botGroupReplyDraft } from '../../../../shared/bots/bot-group-mentions'
import type { NativeChatComposerHandle } from '../native-chat/composer/native-chat-composer-types'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '../native-chat/drafts/native-chat-draft-views'
import type { BotGroupReplyTarget } from './BotGroupReplyBanner'

/**
 * Manages the active reply target for the unified Bot Group bottom composer, prefilling `@Bot`
 * mentions when replying to a bot turn while preserving existing drafts, attachments, and explicit mentions.
 */
export function useBotGroupReplyTarget({
  roomId,
  group,
  bots,
  composerRef
}: {
  roomId: string
  group: BotGroup | undefined
  bots: readonly Bot[]
  composerRef: RefObject<NativeChatComposerHandle | null>
}) {
  const [replyState, setReplyState] = useState<{
    roomId: string
    target: BotGroupReplyTarget
  } | null>(null)
  const replyTarget = replyState?.roomId === roomId ? replyState.target : null
  const lastPrefilledRef = useRef<{ roomId: string; draft: string } | null>(null)

  const clearReplyTarget = useCallback(() => {
    setReplyState(null)
    lastPrefilledRef.current = null
  }, [])

  const prefillBotMention = useCallback(
    (botId: string) => {
      if (!group) {
        return
      }
      const scope = `bot-group:${roomId}`
      const currentDraft = readNativeChatDraftCache(scope)
      const baseDraft =
        lastPrefilledRef.current?.roomId === roomId &&
        lastPrefilledRef.current.draft === currentDraft
          ? ''
          : currentDraft
      const nextDraft = botGroupReplyDraft(botId, baseDraft, group, bots)
      lastPrefilledRef.current =
        baseDraft === '' && nextDraft !== '' ? { roomId, draft: nextDraft } : null
      if (nextDraft !== currentDraft) {
        writeNativeChatDraftCache(scope, nextDraft)
      }
    },
    [roomId, group, bots]
  )

  const replyToBot = useCallback(
    (botId: string) => {
      setReplyState(null)
      prefillBotMention(botId)
      composerRef.current?.focus()
    },
    [prefillBotMention, composerRef]
  )

  const replyToMessage = useCallback(
    (target: BotGroupReplyTarget) => {
      setReplyState({ roomId, target })
      if (target.botId) {
        prefillBotMention(target.botId)
      }
      composerRef.current?.focus()
    },
    [roomId, prefillBotMention, composerRef]
  )

  const displayPlacement = useMemo<BotGroupDisplayPlacement | undefined>(
    () =>
      replyTarget
        ? {
            kind: 'attach',
            messageId: replyTarget.messageId,
            ...(replyTarget.operationId ? { operationId: replyTarget.operationId } : {})
          }
        : undefined,
    [replyTarget]
  )

  return {
    replyTarget,
    displayPlacement,
    replyToMessage,
    replyToBot,
    clearReplyTarget
  }
}
