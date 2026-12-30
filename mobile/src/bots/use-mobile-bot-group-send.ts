import { useCallback, useEffect, useEffectEvent, useState } from 'react'
import type { BotGroup, BotGroupMessage } from '../../../src/shared/bots/groups/bot-group'
import type { BotGroupTranscriptAction } from '../../../src/shared/bots/groups/bot-group-transcript'
import { draftTextHash } from '../drafts/durable-draft-rows'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import { unconfirmedSendRestoredMessage } from '../session/native-chat/composer/delivery/use-mobile-native-chat-unconfirmed-sends'
import {
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  useMobileNativeChatDraftInputs
} from '../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import {
  createUnconfirmedPost,
  unconfirmedPostImagesHash,
  type MobileNativeChatSavedImage,
  type MobileNativeChatUnconfirmedPost
} from '../session/native-chat/composer/drafts/mobile-native-chat-saved-drafts'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import { botFailureMessage } from './core/bot-failure-message'
import { sendGroupPost } from './bot-group-operations'
import type { useBotDraftImages } from './core/use-bot-draft-images'
import type { useMobileBotGroupDraft } from './use-mobile-bot-group-draft'

// The host trims a post's words, so a space typed after it came back leaves it the same post.
const sameUnconfirmedPost = (
  saved: MobileNativeChatUnconfirmedPost,
  text: string,
  images: readonly MobileNativeChatSavedImage[]
): boolean => {
  const trimmed = text.trim()
  return (
    saved.textLength === trimmed.length &&
    saved.textHash === draftTextHash(trimmed) &&
    saved.imagesHash === unconfirmedPostImagesHash(images)
  )
}

/** A read or send recovery clears only the banner it owns. */
export function useMobileBotGroupRoomError() {
  const [error, setState] = useState<{
    message: string
    postId?: string
    transcriptRead?: true
  } | null>(null)
  const setError = useCallback((message: string | null) => {
    setState(message === null ? null : { message })
  }, [])
  const setTranscriptReadError = useCallback((message: string | null) => {
    if (message !== null) {
      // A good read clears its own error, so it must not take the place of any other.
      setState((current) =>
        current && !current.transcriptRead ? current : { message, transcriptRead: true }
      )
    } else {
      setState((current) => (current?.transcriptRead ? null : current))
    }
  }, [])
  const setPostError = useCallback((message: string | null, postId?: string) => {
    setState(message === null ? null : { message, postId })
  }, [])
  const clearPostError = useCallback((postId: string) => {
    setState((current) => (current?.postId === postId ? null : current))
  }, [])
  return {
    message: error?.message ?? null,
    setError,
    setTranscriptReadError,
    setPostError,
    clearPostError
  }
}

/** The room composer's send; a post whose reply was lost stays one post when it is sent again. */
export function useMobileBotGroupSend({
  client,
  group,
  threadId,
  followUps,
  draft,
  photos,
  messages,
  apply,
  setError,
  clearError
}: {
  client: RpcClient
  group: BotGroup | undefined
  threadId: string | undefined
  /** Null until the paired desktop reports it. */
  followUps: boolean | null
  draft: ReturnType<typeof useMobileBotGroupDraft>
  photos: Pick<ReturnType<typeof useBotDraftImages>, 'images' | 'clearSent' | 'returnRefused'>
  /** The room's loaded posts. */
  messages: readonly BotGroupMessage[] | undefined
  apply: (action: BotGroupTranscriptAction) => void
  setError: (message: string | null, postId?: string) => void
  clearError: (postId: string) => void
}): (text: string) => Promise<boolean> {
  const remember = (unconfirmedPost: MobileNativeChatUnconfirmedPost | undefined): void =>
    updateMobileNativeChatDraftInputs(draft.key, (held) => ({ ...held, unconfirmedPost }))
  const returned = useMobileNativeChatDraftInputs(draft.key, 'unconfirmedPost')
  const landed = messages?.some((message) => message.id === returned?.id) ?? false
  // It arrived; only the reply to its send was lost.
  const settleLanded = useEffectEvent(() => {
    if (!returned) {
      return
    }
    // A draft with other words or photos is a message of its own, so it stays whole.
    const attached = photos.images.map(({ path }) => ({ path }))
    const samePhotos = unconfirmedPostImagesHash(attached) === returned.imagesHash
    if (samePhotos && draft.clearReturned(returned)) {
      photos.clearSent(photos.images.map(({ id }) => id))
    }
    remember(undefined)
    clearError(returned.id)
  })
  useEffect(() => {
    if (landed) {
      settleLanded()
    }
  }, [landed])

  return async (text) => {
    if (!group) {
      return false
    }
    const sent = photos.images
    const images = sent.map(({ path }) => ({ path }))
    const last = readMobileNativeChatDraftInputs(draft.key).unconfirmedPost
    const messageId = last && sameUnconfirmedPost(last, text, images) ? last.id : randomV4Uuid()
    draft.clearForSend(text)
    photos.clearSent(sent.map((image) => image.id))
    try {
      const result = await sendGroupPost(client, {
        groupId: group.id,
        revision: group.revision,
        threadId,
        messageId,
        text,
        queueFollowUps: followUps,
        images: images.map(({ path }) => path)
      })
      apply({ kind: 'sent', message: result.message })
      if (last) {
        remember(undefined)
      }
      setError(null)
      return true
    } catch (error) {
      const restoredHash = draft.restoreRefused(text)
      photos.returnRefused(sent)
      remember(createUnconfirmedPost(messageId, text, images, restoredHash))
      setError(
        isRpcDeliveryUnknown(error)
          ? unconfirmedSendRestoredMessage()
          : (botFailureMessage(error) ?? String(error)),
        messageId
      )
      return false
    }
  }
}
