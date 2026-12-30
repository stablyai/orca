// The group composer's structured transport: routes sends and attachment uploads to the room's host
// using a stable member session id, and falls back to text-only on older paired servers.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { callBotGroupRpc, sendBotGroupMessage } from '@/lib/bot-group-rpc'
import { useOrcaAway } from '@/runtime/orca-away/orca-away-status'
import { returnMessageToComposer } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-hand-back'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { journalUnconfirmed } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import { botTarget } from '@/lib/bot-hosts'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { BOTS_GROUP_ATTACHMENTS_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import type { Bot } from '../../../../../shared/bot-types'
import { structuralValuesEqual } from '#shared/collections/structural-value-equality'
import { addressBotReply } from '#shared/bots/groups/bot-group-reply-address'
import { botFailure, botFailureText } from '../../../../../shared/bots/core/bot-failure-copy'
import { botGroupCompactCommand } from '../../../../../shared/bots/groups/bot-group-compact-command'
import {
  botGroupDraftAudience,
  botGroupQuotedReplyDraft,
  roomMentions
} from '../../../../../shared/bots/groups/bot-group-mentions'
import type {
  BotGroup,
  BotGroupMessage,
  BotGroupReplyMode
} from '../../../../../shared/bots/groups/bot-group'
import {
  discardBotItemPendingUpload,
  prepareBotItemPendingUpload,
  registerBotItemPendingUpload,
  releaseBotItemPendingUpload
} from '../../../../../shared/bots/items/bot-item-pending-comment-uploads'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { NativeChatStructuredComposerTransport } from '../../native-chat/composer/submit/native-chat-structured-composer-transport'
import type { NativeChatDeliveryNotice } from '../../native-chat/messages/rows/NativeChatMessageRow'
import { useNativeChatHostOutageTexts } from '../../native-chat/host-access/use-native-chat-host-send-gate'
import { BOT_GROUP_DRAFT_SCOPE_PREFIX } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { botErrorText, botFailureOf } from '../core/bot-presentation'
import type { BotGroupSession } from './BotGroupSessionReader'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { useBotGroupCommands } from './use-bot-group-commands'
import {
  type BotGroupPendingPost,
  type PendingUploadControl,
  settlePendingDecision
} from './bot-group-pending-post'

const NO_OPTIONS: NativeChatStructuredComposerTransport['optionsSurface'] = {
  getSnapshot: () => [],
  subscribe: () => () => {},
  setOption: async () => ({ snapshot: [] }),
  invokeAction: async () => ({ snapshot: [] })
}

// A room post whose window left before the answer: the room may already hold it, so it is kept word
// for word under its id, beside the box's draft, until an open room shows whether it does.
const waitingScopeOf = (draftScope: string): string => `${draftScope}:waiting`

type WaitingPost = BotGroupPendingPost & { savedAt: number; replyMode?: BotGroupReplyMode }

function readWaitingPost(draftScope: string): WaitingPost | null {
  const { messageId, text, images, savedAt, replyMode } = readNativeChatComposerDraft(
    waitingScopeOf(draftScope)
  )
  return messageId
    ? { id: messageId, text, images: images.map(({ path }) => path), savedAt, replyMode }
    : null
}

function forgetWaitingPost(draftScope: string): void {
  updateNativeChatComposerDraft(waitingScopeOf(draftScope), { text: '', images: [] }, 'immediate')
}

/** The words, images and reply go back to the box as a chat's do, after anything typed since. */
function returnPostToBox(draftScope: string, post: BotGroupPendingPost): void {
  const images = post.images.map((path) => ({ type: 'image-ref' as const, path }))
  const blocks = [{ type: 'text' as const, text: post.text }, ...images]
  returnMessageToComposer(
    draftScope,
    `returned-${post.id}`,
    blocks,
    undefined,
    undefined,
    undefined,
    { independent: true }
  )
}

function keepWaitingPost(draftScope: string, post: Omit<WaitingPost, 'savedAt'>): void {
  const earlier = readWaitingPost(draftScope)
  if (earlier && earlier.id !== post.id) {
    returnPostToBox(draftScope, earlier)
  }
  const images = post.images.map((path) => ({ id: path, path }))
  const kept = { text: post.text, images, messageId: post.id, replyMode: post.replyMode }
  updateNativeChatComposerDraft(waitingScopeOf(draftScope), kept, 'immediate')
  journalUnconfirmed()
}

/** Ends the wait for this post, if it was waiting; one the room refused goes back to the box. */
function settleWaitingPost(draftScope: string, messageId: string, refused: boolean): void {
  const waiting = readWaitingPost(draftScope)
  if (waiting?.id !== messageId) {
    return
  }
  forgetWaitingPost(draftScope)
  if (refused) {
    returnPostToBox(draftScope, waiting)
  }
}

/** Reads back until the post shows or a page starts before it was kept. */
async function roomHoldsPost(
  group: BotGroup,
  threadId: string | undefined,
  post: { id: string; savedAt: number }
): Promise<boolean> {
  for (let beforeSequence: number | undefined; ;) {
    const page = await callBotGroupRpc(group, 'bots.groups.read', {
      groupId: group.id,
      threadId,
      beforeSequence
    })
    if (page.messages.some(({ id }) => id === post.id)) {
      return true
    }
    const oldest = page.messages[0]
    if (!page.hasEarlier || !oldest || oldest.createdAt <= post.savedAt) {
      return false
    }
    beforeSequence = oldest.sequence
  }
}

/** The post for the bots it was meant for, should the room ask others by now; null when no text can
 *  say that, because it was for nobody or its bot has left. */
function textForItsBots(post: WaitingPost, group: BotGroup, bots: readonly Bot[]): string | null {
  const { text, replyMode } = post
  const audience = botGroupDraftAudience(text, group, bots)
  if (
    !replyMode ||
    structuralValuesEqual(replyMode, group.replyMode) ||
    audience === 'invalid' ||
    audience.addressed
  ) {
    return text
  }
  if (replyMode.kind === 'all') {
    return addressBotReply('everyone', text, bots)
  }
  const addressed =
    replyMode.kind === 'bot' ? botGroupQuotedReplyDraft(replyMode.botId, text, group, bots) : null
  return addressed === text ? null : addressed
}

/** Never sends by itself: a post the room lacks returns to an empty box, or shows as not sent. */
function useUnsentBotGroupPost(
  draftScope: string,
  group: BotGroup | undefined,
  threadId: string | undefined,
  shown: readonly BotGroupMessage[] | undefined,
  bots: readonly Bot[],
  send: (text: string, images: string[], messageId: string) => unknown
): { post: BotGroupPendingPost; notice: NativeChatDeliveryNotice } | null {
  const t = useTranslate()
  const [unsent, setUnsent] = useState<WaitingPost | null>(null)
  const ready = !useOrcaAway() && group !== undefined && shown !== undefined
  const check = useLatestHandler(async (): Promise<void> => {
    const waiting = readWaitingPost(draftScope)
    setUnsent((current) => (current?.id === waiting?.id ? current : null))
    if (!waiting || !group) {
      return
    }
    const held =
      shown?.some(({ id }) => id === waiting.id) ||
      (await roomHoldsPost(group, threadId, waiting).catch(() => null))
    // Unread, it stays kept and is looked up when the room next opens.
    if (held === null || readWaitingPost(draftScope)?.id !== waiting.id) {
      return
    }
    const box = readNativeChatComposerDraft(draftScope)
    if (!held && (box.text.trim() !== '' || box.images.length > 0)) {
      setUnsent(waiting)
      return
    }
    forgetWaitingPost(draftScope)
    if (!held) {
      returnPostToBox(draftScope, waiting)
      updateNativeChatComposerDraft(draftScope, { messageId: waiting.id }, 'immediate')
    }
  })
  useEffect(() => {
    if (!ready) {
      return undefined
    }
    void check()
    return subscribeToNativeChatComposerDraft(waitingScopeOf(draftScope), () => void check())
  }, [check, draftScope, ready])
  const retry = async (post: WaitingPost): Promise<void> => {
    if (!group) {
      return
    }
    const text = textForItsBots(post, group, bots)
    if (text === null) {
      settleWaitingPost(draftScope, post.id, true)
    } else if (text === post.text) {
      void send(text, post.images, post.id)
      // Under other words the room would refuse the id of a post it took meanwhile.
    } else if (await roomHoldsPost(group, threadId, post)) {
      forgetWaitingPost(draftScope)
    } else {
      void send(text, post.images, post.id)
    }
  }
  if (!unsent || shown?.some(({ id }) => id === unsent.id)) {
    return null
  }
  return {
    post: unsent,
    notice: {
      sending: true,
      text: t('bots.items.activity.notSent', 'Not sent.'),
      onRetry: () => void retry(unsent).catch(() => undefined),
      onDismiss: () => forgetWaitingPost(draftScope)
    }
  }
}

export function useBotGroupComposerTransport(props: {
  roomId: string
  threadId: string | undefined
  group: BotGroup | undefined
  /** The room's loaded messages; undefined until they are read. */
  shown: readonly BotGroupMessage[] | undefined
  /** The room's members on its host, whom a quoted reply addresses. */
  bots: readonly Bot[]
  chosen: BotGroupSession | undefined
  onSent: (message: BotGroupMessage) => void
  onError: (error: string | null) => void
  onSubmitted?: () => void
}) {
  const { roomId, threadId, group, shown, bots, chosen, onSent, onError, onSubmitted } = props
  const draftScope = `${BOT_GROUP_DRAFT_SCOPE_PREFIX}${roomId}`
  const t = useTranslate()
  const followUps = useAppStoreKey('settings', (settings) =>
    settings ? (settings.botFollowUps ?? 'steer') : undefined
  )
  const [pendingPost, setPendingPost] = useState<BotGroupPendingPost | null>(null)
  const activeRef = useRef<PendingUploadControl | null>(null)
  const suppressNextSyntheticErrorRef = useRef(false)

  useEffect(() => {
    return () => {
      const active = activeRef.current
      activeRef.current = null
      setPendingPost(null)
      if (active) {
        discardBotItemPendingUpload(active.id)
        settlePendingDecision(active, 'discard')
      }
    }
  }, [roomId, threadId])

  const retryPendingPost = useCallback(() => {
    settlePendingDecision(activeRef.current, 'retry')
  }, [])

  const discardPendingPost = useCallback(() => {
    const active = activeRef.current
    if (active && !settlePendingDecision(active, 'discard')) {
      discardBotItemPendingUpload(active.id)
    }
  }, [])

  const setPendingIfActive = (messageId: string, next: BotGroupPendingPost | null): void => {
    if (activeRef.current?.id === messageId) {
      setPendingPost(next)
    }
  }

  const clearPending = (messageId: string): void => {
    if (activeRef.current?.id === messageId) {
      activeRef.current = null
      setPendingPost(null)
    }
  }

  const abortPending = (messageId: string): false => {
    discardBotItemPendingUpload(messageId)
    clearPending(messageId)
    suppressNextSyntheticErrorRef.current = true
    return false
  }

  const postToGroup = async (
    sendGroup: BotGroup,
    sendThreadId: string | undefined,
    messageId: string,
    text: string,
    images: readonly string[]
  ): Promise<BotGroupMessage | null> => {
    try {
      const post = {
        groupId: sendGroup.id,
        threadId: sendThreadId,
        revision: sendGroup.revision,
        messageId,
        followUps,
        text,
        ...(images.length > 0 ? { images } : {})
      }
      const message = await sendBotGroupMessage(sendGroup, post, () =>
        keepWaitingPost(draftScope, {
          id: messageId,
          text,
          images: [...images],
          replyMode: sendGroup.replyMode
        })
      )
      settleWaitingPost(draftScope, messageId, false)
      onSent(message)
      onError(null)
      return message
    } catch (error) {
      // Only the room's own refusal says it does not hold the post; any other failure leaves that open.
      if (botFailureOf(error) !== null) {
        settleWaitingPost(draftScope, messageId, true)
      }
      onError(botErrorText(error))
      return null
    }
  }

  /** Posts to the room and shows any refusal itself; the composer's send also mutes its follow-up error. */
  const post = async (
    text: string,
    images: string[] = [],
    messageId = createBrowserUuid()
  ): Promise<BotGroupMessage | null> => {
    if (!group || activeRef.current !== null) {
      return null
    }
    activeRef.current = { id: messageId, decide: null }
    setPendingPost({ id: messageId, text, images })
    const message = await postToGroup(group, threadId, messageId, text, images)
    clearPending(messageId)
    return message
  }

  const unsent = useUnsentBotGroupPost(draftScope, group, threadId, shown, bots, post)

  const target = group ? botTarget(group) : null
  const runtimeEnvironmentId = target ? runtimeTargetEnvironmentId(target) : null
  const hostLabel = useBotHostLabel(group?.hostId ?? 'local')
  const remoteCapability = useStructuredAgentSessionHostCapabilityState(
    runtimeEnvironmentId !== null ? target : null,
    BOTS_GROUP_ATTACHMENTS_RUNTIME_CAPABILITY,
    true
  )
  const commands = useBotGroupCommands(group, bots)
  // An unknown paired-host capability still blocks `images` until verified, but never blames host version.
  const hostTakesAttachments = runtimeEnvironmentId === null || remoteCapability === 'supported'
  const hostName = hostLabel ?? t('bots.items.comment.thisServer', 'This server')
  // The room host's outage holds Send, and its live row's words say why nothing attaches.
  const { sendBlockedReason: outageReason, noticeText } = useNativeChatHostOutageTexts(target)
  const attachmentBlockedNotice =
    noticeText ??
    (remoteCapability === 'unsupported'
      ? t(
          'bots.groups.attachmentsHostTooOld',
          '{{host}} needs an update to attach files in group chats.',
          { host: hostName }
        )
      : t(
          'bots.groups.attachmentsHostUnreachable',
          "Can't reach {{host}}. Check that it's online and connected, then try again.",
          { host: hostName }
        ))
  // Pick a stable member session so typing `@Bot` never changes the composer target mid-upload.
  const uploadSessionId = group?.members[0]?.sessionId ?? null
  const acceptsImages = Boolean(group && hostTakesAttachments && uploadSessionId)
  const sendOut = pendingPost !== null
  const sendBlockedReason =
    outageReason ??
    (sendOut
      ? t(
          'components.native-chat.composer.sendingPreviousMessage',
          'Sending your previous message…'
        )
      : null)

  const transport: NativeChatStructuredComposerTransport = {
    runtime: runtimeEnvironmentId ? 'remote' : 'local',
    sessionId: uploadSessionId ?? draftScope,
    runtimeEnvironmentId,
    ...(runtimeEnvironmentId !== null && !hostTakesAttachments
      ? { sessionPending: true, sessionPendingNotice: attachmentBlockedNotice }
      : {}),
    capturePresentation: chosen?.capturePresentation ?? (() => () => true),
    addressReply: (text, botId) => {
      const sent = group && botId ? botGroupQuotedReplyDraft(botId, text, group, bots) : text
      if (sent === null) {
        return { error: botFailureText(botFailure('groupMentionAmbiguous'), t) }
      }
      if (group && botId && sent === text) {
        const audience = botGroupDraftAudience(text, group, bots)
        // The replied-to bot has left or is not loaded yet; the room's default must not get its words.
        if (audience !== 'invalid' && !audience.addressed) {
          return { error: botFailureText(botFailure('groupBotUnavailable'), t) }
        }
      }
      const command = group && botGroupCompactCommand(sent, roomMentions(sent, group, bots))
      return { text: sent, ...(command ? { command: true } : {}) }
    },
    ...commands,
    acceptsImages,
    worktreeId: group && folderWorkspaceKey(group.folderWorkspaceId),
    optionsSurface: chosen?.optionSurface ?? NO_OPTIONS,
    optionSnapshot: chosen?.optionSnapshot ?? [],
    contextUsage: chosen?.contextUsage,
    sendOut,
    ...(sendBlockedReason !== null ? { sendBlockedReason } : {}),
    send: async (text, attachments, request) => {
      if (!group || activeRef.current !== null) {
        suppressNextSyntheticErrorRef.current = false
        return false
      }
      if (attachments.length > 0 && !hostTakesAttachments) {
        onError(attachmentBlockedNotice)
        suppressNextSyntheticErrorRef.current = true
        return false
      }
      suppressNextSyntheticErrorRef.current = false
      const images = attachments.map(({ path }) => path)
      const prepareAttachments = request?.prepareAttachments
      const messageId = readNativeChatComposerDraft(draftScope).messageId ?? createBrowserUuid()
      if (!prepareAttachments) {
        const ok = (await post(text, images, messageId)) !== null
        suppressNextSyntheticErrorRef.current = !ok
        return ok
      }

      const sendGroup = group
      const sendThreadId = threadId
      registerBotItemPendingUpload(messageId, {
        prepare: async (controls) => {
          const prepared = await prepareAttachments(
            {
              text,
              attachments: attachments.map(({ path, previewUrl, connectionId }) => ({
                path,
                previewUri: previewUrl ?? '',
                ...(connectionId ? { connectionId } : {})
              }))
            },
            () => true,
            controls
          )
          return {
            text: prepared.text,
            paths: prepared.attachments?.map((attachment) => attachment.path) ?? []
          }
        },
        release: () => {}
      })
      activeRef.current = { id: messageId, decide: null }
      setPendingPost({ id: messageId, text, images, upload: 'uploading' })
      onSubmitted?.()

      while (true) {
        const outcome = await prepareBotItemPendingUpload(messageId)
        if (!outcome || outcome.status === 'discarded' || activeRef.current?.id !== messageId) {
          return abortPending(messageId)
        }
        if (outcome.status === 'prepared') {
          setPendingIfActive(messageId, {
            id: messageId,
            text: outcome.text,
            images: [...outcome.paths]
          })
          const message = await postToGroup(
            sendGroup,
            sendThreadId,
            messageId,
            outcome.text,
            outcome.paths
          )
          if (!message) {
            return abortPending(messageId)
          }
          request.onSettled?.('recorded')
          releaseBotItemPendingUpload(messageId)
          clearPending(messageId)
          return true
        }
        setPendingIfActive(messageId, {
          id: messageId,
          text,
          images,
          upload: 'failed',
          ...(outcome.status === 'stalled' ? { stalled: true as const } : {})
        })
        const choice = await new Promise<'retry' | 'discard'>((resolve) => {
          if (activeRef.current?.id !== messageId) {
            resolve('discard')
            return
          }
          activeRef.current.decide = resolve
        })
        if (choice === 'discard' || activeRef.current?.id !== messageId) {
          return abortPending(messageId)
        }
        setPendingIfActive(messageId, { id: messageId, text, images, upload: 'uploading' })
      }
    },
    onError: (error) => {
      // The outage's own row already says why Send waits.
      if (error !== null && (suppressNextSyntheticErrorRef.current || error === outageReason)) {
        suppressNextSyntheticErrorRef.current = false
        return
      }
      suppressNextSyntheticErrorRef.current = false
      onError(error)
    }
  }

  return { transport, post, pendingPost, unsent, retryPendingPost, discardPendingPost }
}
