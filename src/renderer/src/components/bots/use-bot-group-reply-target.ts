import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup, BotGroupDisplayPlacement } from '../../../../shared/bots/bot-group'
import {
  botGroupReplyDraftWithPrefix,
  stripUneditedBotGroupReplyPrefix
} from '../../../../shared/bots/bot-group-mentions'
import type { NativeChatComposerHandle } from '../native-chat/composer/native-chat-composer-types'
import { registerNativeChatReplyCanceller } from '../native-chat/composer/reply/native-chat-reply-target'
import { subscribeToNativeChatComposerDraft } from '../native-chat/drafts/native-chat-composer-draft-store'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '../native-chat/drafts/native-chat-draft-views'
import type { BotGroupReplyTarget } from './BotGroupReplyBanner'

function writeDraftWhileIgnoringSubscription(
  writingRef: RefObject<boolean>,
  scope: string,
  nextDraft: string
): void {
  writingRef.current = true
  try {
    writeNativeChatDraftCache(scope, nextDraft)
  } finally {
    writingRef.current = false
  }
}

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
  const selectionCounterRef = useRef(0)
  const [replyState, setReplyState] = useState<{
    roomId: string
    revision: number
    target: BotGroupReplyTarget
  } | null>(null)
  const activeState = replyState?.roomId === roomId ? replyState : null
  const replyTarget = activeState?.target ?? null
  const replySelectionId = activeState?.revision ?? null
  const activeSelectionRef = useRef<{ roomId: string; revision: number } | null>(null)
  const autoPrefixRef = useRef<{ roomId: string; prefix: string } | null>(null)
  const writingPrefixRef = useRef(false)

  useEffect(() => {
    if (!group) {
      return
    }
    const scope = `bot-group:${roomId}`
    return subscribeToNativeChatComposerDraft(scope, () => {
      if (writingPrefixRef.current) {
        return
      }
      const activePrefix = autoPrefixRef.current
      if (!activePrefix || activePrefix.roomId !== roomId) {
        return
      }
      const currentDraft = readNativeChatDraftCache(scope)
      if (
        stripUneditedBotGroupReplyPrefix(currentDraft, activePrefix.prefix, group, bots) === null
      ) {
        autoPrefixRef.current = null
      }
    })
  }, [roomId, group, bots])

  const stripActiveAutomaticPrefix = useCallback(() => {
    const activePrefix = autoPrefixRef.current
    if (!activePrefix || activePrefix.roomId !== roomId) {
      return
    }
    autoPrefixRef.current = null
    if (!group) {
      return
    }
    const scope = `bot-group:${roomId}`
    const currentDraft = readNativeChatDraftCache(scope)
    const stripped = stripUneditedBotGroupReplyPrefix(
      currentDraft,
      activePrefix.prefix,
      group,
      bots
    )
    if (stripped !== null && stripped !== currentDraft) {
      writeDraftWhileIgnoringSubscription(writingPrefixRef, scope, stripped)
    }
  }, [roomId, group, bots])

  const clearReplyTarget = useCallback(() => {
    selectionCounterRef.current += 1
    activeSelectionRef.current = null
    setReplyState(null)
    stripActiveAutomaticPrefix()
  }, [stripActiveAutomaticPrefix])

  useEffect(() => {
    const scope = `bot-group:${roomId}`
    return registerNativeChatReplyCanceller(scope, () => {
      if (activeSelectionRef.current?.roomId !== roomId) {
        return false
      }
      clearReplyTarget()
      return true
    })
  }, [roomId, clearReplyTarget])

  const consumeReplyTarget = useCallback(
    (expectedSelectionId: number | null) => {
      if (expectedSelectionId === null) {
        return
      }
      const currentSelection = activeSelectionRef.current
      if (
        !currentSelection ||
        currentSelection.roomId !== roomId ||
        currentSelection.revision !== expectedSelectionId
      ) {
        return
      }
      activeSelectionRef.current = null
      if (autoPrefixRef.current?.roomId === roomId) {
        autoPrefixRef.current = null
      }
      setReplyState((current) =>
        current?.roomId === roomId && current.revision === expectedSelectionId ? null : current
      )
    },
    [roomId]
  )

  const prefillBotMention = useCallback(
    (botId: string) => {
      if (!group) {
        return
      }
      const scope = `bot-group:${roomId}`
      const currentDraft = readNativeChatDraftCache(scope)
      const previousPrefix =
        autoPrefixRef.current?.roomId === roomId ? autoPrefixRef.current.prefix : null
      const { draft: nextDraft, automaticPrefix } = botGroupReplyDraftWithPrefix(
        botId,
        currentDraft,
        group,
        bots,
        previousPrefix
      )
      autoPrefixRef.current = automaticPrefix ? { roomId, prefix: automaticPrefix } : null
      if (nextDraft !== currentDraft) {
        writeDraftWhileIgnoringSubscription(writingPrefixRef, scope, nextDraft)
      }
    },
    [roomId, group, bots]
  )

  const replyToBot = useCallback(
    (botId: string) => {
      selectionCounterRef.current += 1
      activeSelectionRef.current = null
      setReplyState(null)
      prefillBotMention(botId)
      composerRef.current?.focus()
    },
    [prefillBotMention, composerRef]
  )

  const replyToMessage = useCallback(
    (target: BotGroupReplyTarget) => {
      const revision = ++selectionCounterRef.current
      activeSelectionRef.current = { roomId, revision }
      setReplyState({ roomId, revision, target })
      if (target.botId) {
        prefillBotMention(target.botId)
      } else {
        stripActiveAutomaticPrefix()
      }
      composerRef.current?.focus()
    },
    [roomId, prefillBotMention, stripActiveAutomaticPrefix, composerRef]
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
    replySelectionId,
    displayPlacement,
    replyToMessage,
    replyToBot,
    clearReplyTarget,
    consumeReplyTarget
  }
}
