// The group composer's structured transport: routes sends and attachment uploads to the room's host
// using a stable member session id, and falls back to text-only on older paired servers.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { BOTS_GROUP_ATTACHMENTS_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import {
  botGroupOwnerMessageBlocks,
  type BotGroup,
  type BotGroupMessage
} from '../../../../shared/bots/bot-group'
import {
  discardBotItemPendingUpload,
  pendingCommentImages,
  prepareBotItemPendingUpload,
  registerBotItemPendingUpload,
  releaseBotItemPendingUpload
} from '../../../../shared/bots/bot-item-pending-comment-uploads'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { NativeChatStructuredComposerTransport } from '../native-chat/composer/submit/native-chat-structured-composer-transport'
import { BOT_GROUP_DRAFT_SCOPE_PREFIX } from '../native-chat/drafts/native-chat-draft-scope'
import { botErrorText } from './bot-presentation'
import type { BotGroupSession } from './BotGroupSessionReader'
import { useBotHostLabel } from './use-bot-host-label'

export type BotGroupPendingPost = {
  id: string
  text: string
  images: string[]
  upload?: 'uploading' | 'failed'
  stalled?: true
}

export function botGroupPendingPostMessage(post: BotGroupPendingPost): NativeChatMessage {
  return {
    id: post.id,
    role: 'user',
    blocks: botGroupOwnerMessageBlocks({
      text: post.text,
      images: pendingCommentImages(post.images)
    }),
    timestamp: null,
    source: 'transcript'
  }
}

type PendingUploadControl = {
  id: string
  decide: ((choice: 'retry' | 'discard') => void) | null
}

const NO_OPTIONS: NativeChatStructuredComposerTransport['optionsSurface'] = {
  getSnapshot: () => [],
  subscribe: () => () => {},
  setOption: async () => ({ snapshot: [] }),
  invokeAction: async () => ({ snapshot: [] })
}

async function sendBotGroupPost(args: {
  group: BotGroup
  threadId: string | undefined
  messageId: string
  text: string
  images: readonly string[]
  onSent: (message: BotGroupMessage) => void
  onError: (error: string | null) => void
}): Promise<boolean> {
  const { group, threadId, messageId, text, images, onSent, onError } = args
  try {
    const { message } = await callBotRpc<{ message: BotGroupMessage }>(group, 'bots.groups.send', {
      groupId: group.id,
      threadId,
      revision: group.revision,
      messageId,
      text,
      ...(images.length > 0 ? { images } : {})
    })
    onSent(message)
    onError(null)
    return true
  } catch (error) {
    onError(botErrorText(error))
    return false
  }
}

function settlePendingDecision(
  active: PendingUploadControl | null,
  choice: 'retry' | 'discard'
): boolean {
  if (!active?.decide) {
    return false
  }
  const decide = active.decide
  active.decide = null
  decide(choice)
  return true
}

export function useBotGroupComposerTransport({
  roomId,
  threadId,
  group,
  chosen,
  onSent,
  onError,
  onSubmitted
}: {
  roomId: string
  threadId: string | undefined
  group: BotGroup | undefined
  chosen: BotGroupSession | undefined
  onSent: (message: BotGroupMessage) => void
  onError: (error: string | null) => void
  onSubmitted?: () => void
}): {
  transport: NativeChatStructuredComposerTransport
  pendingPost: BotGroupPendingPost | null
  retryPendingPost: () => void
  discardPendingPost: () => void
} {
  const t = useTranslate()
  const [pendingPost, setPendingPost] = useState<BotGroupPendingPost | null>(null)
  const activeRef = useRef<PendingUploadControl | null>(null)

  useEffect(() => {
    return () => {
      const active = activeRef.current
      if (!active) {
        return
      }
      activeRef.current = null
      discardBotItemPendingUpload(active.id)
      settlePendingDecision(active, 'discard')
    }
  }, [])

  const retryPendingPost = useCallback(() => {
    settlePendingDecision(activeRef.current, 'retry')
  }, [])

  const discardPendingPost = useCallback(() => {
    const active = activeRef.current
    if (!active || settlePendingDecision(active, 'discard')) {
      return
    }
    discardBotItemPendingUpload(active.id)
  }, [])

  const clearPending = (messageId: string): void => {
    if (activeRef.current?.id === messageId) {
      activeRef.current = null
    }
    setPendingPost(null)
  }

  const target = group ? botTarget(group) : null
  const runtimeEnvironmentId = target ? runtimeTargetEnvironmentId(target) : null
  const hostLabel = useBotHostLabel(group?.hostId ?? 'local')
  const remoteCapability = useStructuredAgentSessionHostCapabilityState(
    runtimeEnvironmentId !== null ? target : null,
    BOTS_GROUP_ATTACHMENTS_RUNTIME_CAPABILITY
  )
  // An unknown paired-host capability is treated as unsupported so older servers never see `images`.
  const hostTakesAttachments = runtimeEnvironmentId === null || remoteCapability === 'supported'
  const hostTooOldNotice = t(
    'bots.groups.attachmentsHostTooOld',
    '{{host}} needs an update to attach files in group chats.',
    { host: hostLabel ?? t('bots.items.comment.thisServer', 'This server') }
  )
  // Pick a stable member session so typing `@Bot` never changes the composer target mid-upload.
  const uploadSessionId = group?.members[0]?.sessionId ?? null
  const acceptsImages = Boolean(group && hostTakesAttachments && uploadSessionId)
  const sendOut = pendingPost !== null

  const transport: NativeChatStructuredComposerTransport = {
    runtime: runtimeEnvironmentId ? 'remote' : 'local',
    sessionId: uploadSessionId ?? `${BOT_GROUP_DRAFT_SCOPE_PREFIX}${roomId}`,
    runtimeEnvironmentId,
    ...(runtimeEnvironmentId !== null && !hostTakesAttachments
      ? { sessionPending: true, sessionPendingNotice: hostTooOldNotice }
      : {}),
    capturePresentation: chosen?.capturePresentation ?? (() => () => true),
    acceptsImages,
    worktreeId: group && folderWorkspaceKey(group.folderWorkspaceId),
    optionsSurface: chosen?.optionSurface ?? NO_OPTIONS,
    optionSnapshot: chosen?.optionSnapshot ?? [],
    sendOut,
    ...(sendOut
      ? {
          sendBlockedReason: t(
            'components.native-chat.composer.sendingPreviousMessage',
            'Sending your previous message…'
          )
        }
      : {}),
    send: async (text, attachments, request) => {
      if (!group || activeRef.current !== null) {
        return false
      }
      if (attachments.length > 0 && !hostTakesAttachments) {
        onError(hostTooOldNotice)
        return false
      }
      const messageId = createBrowserUuid()
      const images = attachments.map(({ path }) => path)
      const prepareAttachments = request?.prepareAttachments
      if (!prepareAttachments) {
        activeRef.current = { id: messageId, decide: null }
        setPendingPost({ id: messageId, text, images })
        const ok = await sendBotGroupPost({
          group,
          threadId,
          messageId,
          text,
          images,
          onSent,
          onError
        })
        clearPending(messageId)
        return ok
      }

      const sendGroup = group
      const sendThreadId = threadId
      const stagedAttachments = attachments.map(({ path, previewUrl, connectionId }) => ({
        path,
        previewUri: previewUrl ?? '',
        ...(connectionId ? { connectionId } : {})
      }))
      registerBotItemPendingUpload(messageId, {
        prepare: async (controls) => {
          const prepared = await prepareAttachments(
            { text, attachments: stagedAttachments },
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
        if (!outcome || outcome.status === 'discarded') {
          clearPending(messageId)
          return false
        }
        if (outcome.status === 'prepared') {
          setPendingPost({ id: messageId, text: outcome.text, images: [...outcome.paths] })
          const ok = await sendBotGroupPost({
            group: sendGroup,
            threadId: sendThreadId,
            messageId,
            text: outcome.text,
            images: outcome.paths,
            onSent,
            onError
          })
          if (ok) {
            request.onSettled?.('recorded')
            releaseBotItemPendingUpload(messageId)
          } else {
            discardBotItemPendingUpload(messageId)
          }
          clearPending(messageId)
          return ok
        }
        setPendingPost({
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
        if (choice === 'discard') {
          discardBotItemPendingUpload(messageId)
          clearPending(messageId)
          return false
        }
        setPendingPost({ id: messageId, text, images, upload: 'uploading' })
      }
    },
    dispatchCommand: async (text) =>
      text.startsWith('/')
        ? {
            handled: true,
            accepted: false,
            error: t(
              'bots.groups.useEachBotSNativeSessionForCommands',
              'Use each bot’s native session for commands.'
            )
          }
        : { handled: false, accepted: false, error: null },
    onError
  }

  return { transport, pendingPost, retryPendingPost, discardPendingPost }
}
