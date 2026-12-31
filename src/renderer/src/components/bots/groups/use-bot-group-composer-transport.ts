// The group composer's structured transport: routes sends and attachment uploads to the room's host
// using a stable member session id, and falls back to text-only on older paired servers.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { sendBotGroupMessage } from '@/lib/bot-group-rpc'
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
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { BOT_GROUP_DRAFT_SCOPE_PREFIX } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { botErrorText } from '../core/bot-presentation'
import type { BotGroupSession } from './BotGroupSessionReader'
import { useBotGroupAgentPick, type BotGroupPicksSaved } from './use-bot-group-agent-pick'
import { useBotGroupAttachmentHost } from './use-bot-group-attachment-host'
import { useBotGroupCommands } from './use-bot-group-commands'
import {
  type BotGroupPendingPost,
  holdPostForPicks,
  type PendingUploadControl,
  settlePendingDecision
} from './bot-group-pending-post'

const NO_OPTIONS: NativeChatStructuredComposerTransport['optionsSurface'] = {
  getSnapshot: () => [],
  subscribe: () => () => {},
  setOption: async () => ({ snapshot: [] }),
  invokeAction: async () => ({ snapshot: [] })
}

async function withUploadWatch<T>(stopWatch: () => void, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } finally {
    stopWatch()
  }
}

export function useBotGroupComposerTransport(props: {
  roomId: string
  threadId: string | undefined
  group: BotGroup | undefined
  /** The room's members on its host, whom a quoted reply addresses. */
  bots: readonly Bot[]
  chosen: BotGroupSession | undefined
  onSent: (message: BotGroupMessage) => void
  onError: (error: string | null) => void
  onSubmitted?: () => void
}) {
  const { roomId, threadId, group, bots, chosen, onSent, onError, onSubmitted } = props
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
        active.stopWatch?.()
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
    if (!active) {
      return
    }
    active.stopWatch?.()
    if (!settlePendingDecision(active, 'discard')) {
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
      activeRef.current.stopWatch?.()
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

  const worktreeId = group && folderWorkspaceKey(group.folderWorkspaceId)
  const { harnessSwitch, watchPicks } = useBotGroupAgentPick(group?.hostId, worktreeId, chosen)

  const postToGroup = async (
    sendGroup: BotGroup,
    sendThreadId: string | undefined,
    pending: BotGroupPendingPost,
    picksSaved: BotGroupPicksSaved,
    draft?: ReturnType<typeof readNativeChatComposerDraft>,
    onHeld?: () => void
  ): Promise<BotGroupMessage | null> => {
    try {
      const show = (next: BotGroupPendingPost): void => setPendingIfActive(pending.id, next)
      const held = await holdPostForPicks(activeRef.current, picksSaved(), pending, show, onHeld)
      // Leaving the room or dismissing can land between the save and this send.
      if (!held || activeRef.current?.id !== pending.id) {
        return null
      }
      const post = {
        groupId: sendGroup.id,
        threadId: sendThreadId,
        revision: sendGroup.revision,
        messageId: pending.id,
        followUps,
        text: pending.text,
        ...(pending.images.length > 0 ? { images: pending.images } : {})
      }
      const message = await sendBotGroupMessage(
        sendGroup,
        post,
        draft && { scope: draftScope, draft }
      )
      onSent(message)
      onError(null)
      return message
    } catch (error) {
      onError(botErrorText(error))
      return null
    }
  }

  /** Posts to the room once its bots' agent picks are saved, and shows any refusal itself; the
   *  composer's send also mutes its follow-up error. */
  const post = async (
    text: string,
    images: string[] = [],
    draft?: ReturnType<typeof readNativeChatComposerDraft>,
    onHeld?: () => void
  ): Promise<BotGroupMessage | null> => {
    if (!group || activeRef.current !== null) {
      return null
    }
    const pending = { id: createBrowserUuid(), text, images }
    activeRef.current = { id: pending.id, decide: null }
    setPendingPost(pending)
    const picksSaved = watchPicks(text, images.length, group, bots)
    const message = await postToGroup(group, threadId, pending, picksSaved, draft, onHeld)
    clearPending(pending.id)
    return message
  }

  const { runtimeEnvironmentId, hostTakesAttachments, outageReason, attachmentBlockedNotice } =
    useBotGroupAttachmentHost(group)
  const commands = useBotGroupCommands(group, bots)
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
    worktreeId,
    harnessSwitch,
    switchSessionId: chosen?.sessionId,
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
      const draft = readNativeChatComposerDraft(draftScope)
      if (!prepareAttachments) {
        const ok = (await post(text, images, draft, onSubmitted)) !== null
        suppressNextSyntheticErrorRef.current = !ok
        return ok
      }

      const messageId = createBrowserUuid()
      const picksSaved = watchPicks(text, images.length, group, bots)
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
      const watch = new AbortController()
      const stopWatch = (): void => {
        watch.abort()
      }
      activeRef.current = { id: messageId, decide: null, stopWatch }
      setPendingPost({ id: messageId, text, images, upload: 'uploading' })
      onSubmitted?.()
      // A pick that fails mid-upload stops the post now, not after files it will never carry.
      void picksSaved(watch.signal)?.catch((error: unknown) => {
        if (!watch.signal.aborted && activeRef.current?.id === messageId) {
          onError(botErrorText(error))
          discardPendingPost()
        }
      })

      return withUploadWatch(stopWatch, async () => {
        while (true) {
          const outcome = await prepareBotItemPendingUpload(messageId)
          if (!outcome || outcome.status === 'discarded' || activeRef.current?.id !== messageId) {
            return abortPending(messageId)
          }
          if (outcome.status === 'prepared') {
            stopWatch()
            const prepared = { id: messageId, text: outcome.text, images: [...outcome.paths] }
            setPendingIfActive(messageId, prepared)
            const message = await postToGroup(sendGroup, sendThreadId, prepared, picksSaved, draft)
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
      })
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
