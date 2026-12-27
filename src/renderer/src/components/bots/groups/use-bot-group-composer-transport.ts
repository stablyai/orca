// The group composer's structured transport: routes sends and attachment uploads to the room's host
// using a stable member session id, and falls back to text-only on older paired servers.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BotGroupSmartSend } from '#shared/bots/groups/bot-group-command-schemas'
import { smartReplyPlan } from '#shared/bots/groups/bot-group-smart-replies'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { BOTS_GROUP_ATTACHMENTS_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import type { Bot } from '../../../../../shared/bot-types'
import { botFailure, botFailureText } from '../../../../../shared/bots/core/bot-failure-copy'
import { botGroupCompactCommand } from '../../../../../shared/bots/groups/bot-group-compact-command'
import {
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
import { botErrorText } from '../core/bot-presentation'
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

type GroupComposerProps = {
  roomId: string
  threadId: string | undefined
  group: BotGroup | undefined
  /** The room's members on its host, whom a quoted reply addresses. */
  bots: readonly Bot[]
  messages: readonly BotGroupMessage[]
  previewRecipientId: string | null
  chosen: BotGroupSession | undefined
  onSent: (message: BotGroupMessage) => void
  onError: (error: string | null) => void
  onSubmitted?: () => void
}

function useGroupPost({ bots, messages, previewRecipientId, onError, onSent }: GroupComposerProps) {
  const t = useTranslate()
  const followUps = useAppStoreKey('settings', (settings) =>
    settings ? (settings.botFollowUps ?? 'steer') : undefined
  )
  const unconfirmed = useRef<{ draft: string; request: BotGroupSmartSend } | null>(null)
  const postToGroup = async (
    sendGroup: BotGroup,
    sendThreadId: string | undefined,
    messageId: string,
    text: string,
    images: readonly string[],
    draft: string
  ): Promise<BotGroupMessage | null> => {
    try {
      const post = {
        groupId: sendGroup.id,
        threadId: sendThreadId,
        revision: sendGroup.revision,
        messageId,
        followUps
      }
      // A committed post may itself change the preview. Retry the exact original IPC payload.
      const desktop = sendGroup.hostId === 'local' && !isWebClientLocation()
      const retry =
        desktop && unconfirmed.current?.draft === draft ? unconfirmed.current.request : null
      const plan =
        desktop && !retry
          ? smartReplyPlan(sendGroup, bots, messages, text, Date.now(), images.length > 0)
          : null
      let message: BotGroupMessage
      if (retry || plan) {
        const request = retry ?? {
          ...post,
          text,
          expectedRecipient: previewRecipientId ?? plan?.pick?.id,
          ...(images.length > 0 ? { images: [...images] } : {})
        }
        unconfirmed.current = { draft, request }
        const result = await window.api.botGroupJev?.send(request)
        if (unconfirmed.current?.request === request) {
          unconfirmed.current = null
        }
        if (result === 'rosterChanged') {
          onError(
            t(
              'bots.groups.smartRosterChanged',
              'Review the members and save Smart replies again before using Jev, or mention a bot with @.'
            )
          )
          return null
        }
        if (result === 'unavailable') {
          onError(
            t(
              'bots.groups.smartUnavailable',
              'Jev is unavailable. Check your key or mention a bot with @.'
            )
          )
          return null
        }
        if (!result) {
          onError(
            plan?.attachments || request.images?.length
              ? t(
                  'bots.groups.smartAttachmentChoose',
                  'Smart replies can only send attachments to a bot on this computer. Mention a local bot with @.'
                )
              : t('bots.groups.smartChoose', 'No clear recipient. Mention a bot with @ to send.')
          )
          return null
        }
        message = result
      } else {
        unconfirmed.current = null
        const sent = await callBotRpc<{ message: BotGroupMessage }>(sendGroup, 'bots.groups.send', {
          ...post,
          text,
          ...(images.length > 0 ? { images } : {})
        })
        message = sent.message
      }
      onSent(message)
      onError(null)
      return message
    } catch (error) {
      onError(botErrorText(error))
      return null
    }
  }

  return { postToGroup, unconfirmed }
}

export function useBotGroupComposerTransport(props: GroupComposerProps) {
  const { roomId, threadId, group, bots, chosen, onError, onSubmitted } = props
  const t = useTranslate()
  const { postToGroup, unconfirmed } = useGroupPost(props)
  const [pendingPost, setPendingPost] = useState<BotGroupPendingPost | null>(null)
  const activeRef = useRef<PendingUploadControl | null>(null)
  const suppressNextSyntheticErrorRef = useRef(false)

  useEffect(() => {
    return () => {
      const active = activeRef.current
      activeRef.current = null
      unconfirmed.current = null
      setPendingPost(null)
      if (active) {
        discardBotItemPendingUpload(active.id)
        settlePendingDecision(active, 'discard')
      }
    }
  }, [roomId, threadId, unconfirmed])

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

  /** Posts to the room and shows any refusal itself; the composer's send also mutes its follow-up error. */
  const post = async (
    text: string,
    images: string[] = [],
    draft?: string
  ): Promise<BotGroupMessage | null> => {
    if (!group || activeRef.current !== null) {
      return null
    }
    const messageId = createBrowserUuid()
    activeRef.current = { id: messageId, decide: null }
    setPendingPost({ id: messageId, text, images })
    const identity = draft ?? JSON.stringify([group.hostId, group.id, threadId, text, images])
    const message = await postToGroup(group, threadId, messageId, text, images, identity)
    clearPending(messageId)
    return message
  }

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
    sessionId: uploadSessionId ?? `${BOT_GROUP_DRAFT_SCOPE_PREFIX}${roomId}`,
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
      // Identify the authored attachments before staging gives them new host paths.
      const draft = JSON.stringify([
        group.hostId,
        group.id,
        threadId,
        text,
        attachments.map(({ id, connectionId, path }) => [id, connectionId, path])
      ])
      if (!prepareAttachments || unconfirmed.current?.draft === draft) {
        const ok = (await post(text, images, draft)) !== null
        if (ok && prepareAttachments) {
          request.onSettled?.('recorded')
        }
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
            outcome.paths,
            draft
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
      if (error !== null && suppressNextSyntheticErrorRef.current) {
        suppressNextSyntheticErrorRef.current = false
        return
      }
      suppressNextSyntheticErrorRef.current = false
      onError(error)
    }
  }

  return { transport, post, pendingPost, retryPendingPost, discardPendingPost }
}
