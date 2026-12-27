import { useEffect, useEffectEvent } from 'react'
import type { BotGroupMessage } from '../../../src/shared/bots/groups/bot-group'
import {
  botGroupPostText,
  type BotGroupComposerRoom
} from '../../../src/shared/bots/groups/bot-group-post-text'
import type { BotGroupTranscriptAction } from '../../../src/shared/bots/groups/bot-group-transcript'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import { unconfirmedSendRestoredMessage } from '../session/native-chat/composer/delivery/use-mobile-native-chat-unconfirmed-sends'
import {
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  useMobileNativeChatDraftInputs
} from '../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import type { MobileNativeChatUnconfirmedPost } from '../session/native-chat/composer/drafts/mobile-native-chat-saved-drafts'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import { botFailureMessage } from './core/bot-failure-message'
import { sendGroupPost } from './bot-group-operations'
import type { useBotDraftImages } from './core/use-bot-draft-images'
import type { useMobileBotGroupDraft } from './use-mobile-bot-group-draft'

// The host trims a post's words, so a space typed after it came back leaves it the same post.
const postKey = ({ text, images }: Omit<MobileNativeChatUnconfirmedPost, 'id'>): string =>
  JSON.stringify([text.trim(), images])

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
  setError
}: {
  client: RpcClient
  group: BotGroupComposerRoom | undefined
  threadId: string | undefined
  /** Null until the paired desktop reports it. */
  followUps: boolean | null
  draft: ReturnType<typeof useMobileBotGroupDraft>
  photos: Pick<ReturnType<typeof useBotDraftImages>, 'images' | 'clearSent' | 'returnRefused'>
  /** The room's loaded posts. */
  messages: readonly BotGroupMessage[] | undefined
  apply: (action: BotGroupTranscriptAction) => void
  setError: (message: string | null) => void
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
    const samePhotos = postKey({ text: returned.text, images: attached }) === postKey(returned)
    if (samePhotos && draft.clearReturned(returned.text)) {
      photos.clearSent(photos.images.map(({ id }) => id))
    }
    remember(undefined)
    setError(null)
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
    const post = { text, images: sent.map(({ path }) => ({ path })) }
    const last = readMobileNativeChatDraftInputs(draft.key).unconfirmedPost
    const retry = Boolean(last && postKey(last) === postKey(post))
    const messageId = retry && last ? last.id : randomV4Uuid()
    const legacyPunctuation =
      retry && last?.legacyPunctuation !== undefined
        ? last.legacyPunctuation
        : Boolean(group.legacyPunctuation)
    draft.clearForSend(text)
    photos.clearSent(sent.map((image) => image.id))
    try {
      const result = await sendGroupPost(client, {
        groupId: group.id,
        revision: group.revision,
        threadId,
        messageId,
        text: botGroupPostText(text, legacyPunctuation),
        queueFollowUps: followUps,
        images: post.images.map(({ path }) => path)
      })
      apply({ kind: 'sent', message: result.message })
      if (last) {
        remember(undefined)
      }
      setError(null)
      return true
    } catch (error) {
      draft.restoreRefused(text)
      photos.returnRefused(sent)
      remember({ id: messageId, ...post, legacyPunctuation })
      setError(
        isRpcDeliveryUnknown(error)
          ? unconfirmedSendRestoredMessage()
          : (botFailureMessage(error) ?? String(error))
      )
      return false
    }
  }
}
