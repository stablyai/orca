import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import type { BotGroup, BotGroupMessage } from '../../../src/shared/bots/groups/bot-group'
import {
  sameBotGroupAudience,
  type BotGroupTranscriptAction
} from '../../../src/shared/bots/groups/bot-group-transcript'
import { draftTextHash } from '../drafts/durable-draft-rows'
import { randomV4Uuid } from '../platform/random-v4-uuid'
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
import {
  addPendingBotGroupPost,
  dropPendingBotGroupPost,
  markPendingBotGroupPost,
  usePendingBotGroupPosts,
  type PendingBotGroupPost
} from './bot-group-pending-posts'
import { botErrorText, botFailureCode } from './core/bot-failure-message'
import { groupRead, sendGroupPost } from './bot-group-operations'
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

type RoomError = { message: string; postId?: string; transcriptRead?: true }

/** Each room's own error: one that comes in for a room left meanwhile waits there. A read or send
 *  recovery clears only the banner it owns. */
export function useMobileBotGroupRoomError(roomId: string) {
  const [errors, setErrors] = useState<Readonly<Record<string, RoomError | null>>>({})
  const change = useCallback(
    (next: (current: RoomError | null) => RoomError | null) =>
      setErrors((held) => {
        const current = held[roomId] ?? null
        const error = next(current)
        return error === current ? held : { ...held, [roomId]: error }
      }),
    [roomId]
  )
  const setError = useCallback(
    (message: string | null) => change(() => (message === null ? null : { message })),
    [change]
  )
  const setTranscriptReadError = useCallback(
    (message: string | null) =>
      change((current) => {
        if (message === null) {
          return current?.transcriptRead ? null : current
        }
        // A good read clears its own error, so it must not take the place of any other.
        return current && !current.transcriptRead ? current : { message, transcriptRead: true }
      }),
    [change]
  )
  const setPostError = useCallback(
    (message: string | null, postId?: string) =>
      change(() => (message === null ? null : { message, postId })),
    [change]
  )
  const clearPostError = useCallback(
    (postId: string) => change((current) => (current?.postId === postId ? null : current)),
    [change]
  )
  return {
    message: errors[roomId]?.message ?? null,
    setError,
    setTranscriptReadError,
    setPostError,
    clearPostError
  }
}

export type PendingBotGroupPostActions = {
  sendAgain: (post: PendingBotGroupPost) => Promise<boolean>
  /** Puts a failed post's words and photos back in the box. */
  edit: (post: PendingBotGroupPost) => void
}

/** The room composer's send. A post shows at once and stays until the room lists it: one that failed can be
 *  sent again as the same post, or go back to the box. */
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
}): {
  send: (text: string) => Promise<boolean>
  /** The post last sent from this room's box. */
  sentId: string | undefined
  pending: readonly PendingBotGroupPost[]
  /** Stable, so typing never redraws the room's posts. */
  pendingActions: PendingBotGroupPostActions
} {
  const { key } = draft
  const remember = (unconfirmedPost: MobileNativeChatUnconfirmedPost | undefined): void =>
    updateMobileNativeChatDraftInputs(key, (held) => ({ ...held, unconfirmedPost }))
  const returned = useMobileNativeChatDraftInputs(key, 'unconfirmedPost')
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

  const [sentId, setSentId] = useState<string>()
  const waiting = usePendingBotGroupPosts(key)
  const pending = useMemo(
    () => waiting.filter(({ id }) => !messages?.some((message) => message.id === id)),
    [waiting, messages]
  )
  useEffect(() => {
    for (const { id } of waiting) {
      if (!pending.some((post) => post.id === id)) {
        dropPendingBotGroupPost(key, id)
        clearError(id)
      }
    }
  }, [key, waiting, pending, clearError])

  const deliver = async (post: PendingBotGroupPost, to: BotGroup): Promise<boolean> => {
    clearError(post.id)
    const sendTo = ({ id, revision }: BotGroup) =>
      sendGroupPost(client, {
        groupId: id,
        revision,
        threadId,
        messageId: post.id,
        text: post.text,
        queueFollowUps: followUps,
        images: post.images.map(({ path }) => path)
      })
    try {
      const result = await sendTo(to).catch(async (error: unknown) => {
        // Stop moves the group on as well: with the same bots answering, the post still means what it did.
        if (botFailureCode(error) !== 'groupChangedBeforeSend') {
          throw error
        }
        const { group: now } = groupRead.interpret(
          await groupRead.request(client, { groupId: to.id, threadId })
        )
        if (!sameBotGroupAudience(to, now)) {
          throw error
        }
        return sendTo(now)
      })
      apply({ kind: 'sent', message: result.message })
      dropPendingBotGroupPost(key, post.id)
      return true
    } catch (error) {
      markPendingBotGroupPost(key, post.id, true)
      // The post itself says it wasn't sent; only the host's own reason adds to that.
      if (!isRpcDeliveryUnknown(error)) {
        setError(botErrorText(error), post.id)
      }
      return false
    }
  }

  const actions: PendingBotGroupPostActions = {
    sendAgain: async (post) => {
      if (!group) {
        return false
      }
      markPendingBotGroupPost(key, post.id, false)
      return deliver(post, group)
    },
    edit: (post) => {
      const restoredHash = draft.restoreRefused(post.text)
      photos.returnRefused(post.images)
      remember(createUnconfirmedPost(post.id, post.text, post.images, restoredHash))
      dropPendingBotGroupPost(key, post.id)
      clearError(post.id)
    }
  }
  const latest = useRef(actions)
  useLayoutEffect(() => {
    latest.current = actions
  })
  const [pendingActions] = useState<PendingBotGroupPostActions>(() => ({
    sendAgain: (post) => latest.current.sendAgain(post),
    edit: (post) => latest.current.edit(post)
  }))

  return {
    sentId,
    pending,
    pendingActions,
    send: async (text) => {
      if (!group) {
        return false
      }
      const images = photos.images
      const last = readMobileNativeChatDraftInputs(key).unconfirmedPost
      const same = last && sameUnconfirmedPost(last, text, images)
      const post = {
        id: same ? last.id : randomV4Uuid(),
        text,
        images,
        createdAt: Date.now(),
        failed: false
      }
      draft.clearForSend(text)
      photos.clearSent(images.map(({ id }) => id))
      if (last) {
        remember(undefined)
      }
      addPendingBotGroupPost(key, post)
      setSentId(post.id)
      void deliver(post, group)
      return true
    }
  }
}
