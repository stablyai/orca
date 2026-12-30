// The group composer's structured transport: routes sends and attachment uploads to the room's host
// using a stable member session id, and falls back to text-only on older paired servers.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { sendBotGroupMessage } from '@/lib/bot-group-rpc'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  appendToNativeChatComposerDraft,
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
import { botFailure, botFailureText } from '../../../../../shared/bots/core/bot-failure-copy'
import { botGroupCompactCommand } from '../../../../../shared/bots/groups/bot-group-compact-command'
import {
  botGroupDraftAudience,
  botGroupQuotedReplyDraft,
  roomMentions
} from '../../../../../shared/bots/groups/bot-group-mentions'
import type { BotGroup, BotGroupMessage } from '../../../../../shared/bots/groups/bot-group'
import {
  discardBotItemPendingUpload,
  prepareBotItemPendingUpload,
  registerBotItemPendingUpload,
  releaseBotItemPendingUpload
} from '../../../../../shared/bots/items/bot-item-pending-comment-uploads'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { NativeChatStructuredComposerTransport } from '../../native-chat/composer/submit/native-chat-structured-composer-transport'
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
// for word under its id, beside the box's draft, until the room answers for that id.
const waitingScopeOf = (draftScope: string): string => `${draftScope}:waiting`

function keepWaitingBotGroupPost(
  draftScope: string,
  post: { messageId: string; text: string; images: readonly string[] }
): void {
  const images = post.images.map((path) => ({ id: path, path }))
  updateNativeChatComposerDraft(waitingScopeOf(draftScope), { ...post, images }, 'immediate')
  journalUnconfirmed()
}

/** Ends the wait if this post was the one waiting; a refused one is not in the room, so its words
 *  go back to the box. */
function settleWaitingBotGroupPost(draftScope: string, messageId: string, refused: boolean): void {
  const scope = waitingScopeOf(draftScope)
  const { messageId: waitingId, text, images } = readNativeChatComposerDraft(scope)
  if (waitingId !== messageId) {
    return
  }
  updateNativeChatComposerDraft(scope, { text: '', images: [] }, 'immediate')
  if (refused) {
    appendToNativeChatComposerDraft(draftScope, { text, images }, undefined, undefined, true)
  }
}

/** Asks again for the post an earlier window left waiting, as that window would have. */
function useResumeWaitingBotGroupPost(
  draftScope: string,
  roomReady: boolean,
  post: (text: string, images: string[], messageId: string) => unknown
): void {
  const scope = waitingScopeOf(draftScope)
  const resume = useLatestHandler((): void => {
    const { messageId, text, images } = readNativeChatComposerDraft(scope)
    if (messageId) {
      const paths = images.map(({ path }) => path)
      void post(text, paths, messageId)
    }
  })
  useEffect(() => {
    if (!roomReady) {
      return undefined
    }
    resume()
    return subscribeToNativeChatComposerDraft(scope, resume)
  }, [resume, roomReady, scope])
}

export function useBotGroupComposerTransport(props: {
  roomId: string
  threadId: string | undefined
  group: BotGroup | undefined
  /** The room's messages are read: a refusal shown earlier would be cleared by that read. */
  loaded: boolean
  /** The room's members on its host, whom a quoted reply addresses. */
  bots: readonly Bot[]
  chosen: BotGroupSession | undefined
  onSent: (message: BotGroupMessage) => void
  onError: (error: string | null) => void
  onSubmitted?: () => void
}) {
  const { roomId, threadId, group, loaded, bots, chosen, onSent, onError, onSubmitted } = props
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
        keepWaitingBotGroupPost(draftScope, { messageId, text, images })
      )
      settleWaitingBotGroupPost(draftScope, messageId, false)
      onSent(message)
      onError(null)
      return message
    } catch (error) {
      // Only the room's own refusal says it does not hold the post; any other failure leaves that open.
      if (botFailureOf(error) !== null) {
        settleWaitingBotGroupPost(draftScope, messageId, true)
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

  useResumeWaitingBotGroupPost(draftScope, loaded && group !== undefined, post)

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
      if (!prepareAttachments) {
        const ok = (await post(text, images)) !== null
        suppressNextSyntheticErrorRef.current = !ok
        return ok
      }

      const messageId = createBrowserUuid()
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

  return { transport, post, pendingPost, retryPendingPost, discardPendingPost }
}
