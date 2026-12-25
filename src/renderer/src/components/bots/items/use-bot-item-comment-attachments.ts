// Stage the files on the item's host. The host claims them for the chat receiving the comment.
import { useCallback, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostHas, useBotHostVerified } from '@/lib/bot-host-status'
import { botTarget } from '@/lib/bot-hosts'
import type {
  NativeChatAttachmentOwner,
  NativeChatStructuredAttachmentSession
} from '../../native-chat/attachments/uploads/native-chat-attachment-owner'
import {
  BOTS_ITEM_ATTACHMENT_STAGING_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_ATTACHMENTS_RUNTIME_CAPABILITY
} from '../../../../../shared/bot-runtime-capabilities'
import { botItemAttachmentTarget } from '../../../../../shared/agent-session/agent-session-attachments'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import type { NativeChatComposerNotice } from '../../native-chat/composer/controls/native-chat-composer-notice'
import { useNativeChatHostOutage } from '../../native-chat/host-access/use-native-chat-host-outage'
import { useNativeChatHostOutageNotice } from '../../native-chat/host-access/use-native-chat-host-outage-notice'

export type BotItemCommentAttachTarget = {
  /** The bot's folder workspace, which drops and pastes resolve their owner against. */
  worktreeId: string
  /** Null: the bot runs on this computer. */
  runtimeEnvironmentId: string | null
}

export type BotItemCommentAttachments = {
  /** The chat uploads go to; null when nothing can be attached. */
  session: NativeChatStructuredAttachmentSession | null
  /** Why a paste or drop can't attach, said in place of attaching. */
  blocked: string | null
  /** The host's outage, said live while it lasts. */
  hostNotice: NativeChatComposerNotice | null
}

export function useBotItemCommentAttachments(
  bot: Pick<Bot, 'hostId'>,
  item: Pick<BotItem, 'chat' | 'uid'>,
  target: BotItemCommentAttachTarget | null
): BotItemCommentAttachments {
  const t = useTranslate()
  const hostLabel = useBotHostLabel(bot.hostId)
  const environmentId = target?.runtimeEnvironmentId ?? null
  const hostNotice = useNativeChatHostOutageNotice(useNativeChatHostOutage(botTarget(bot)))
  const hostVerified = useBotHostVerified(bot.hostId)
  const hostTakesComments = useBotHostHas(
    bot.hostId,
    BOTS_ITEM_COMMENT_ATTACHMENTS_RUNTIME_CAPABILITY
  )
  const hostTakesStaging = useBotHostHas(
    bot.hostId,
    BOTS_ITEM_ATTACHMENT_STAGING_RUNTIME_CAPABILITY
  )
  // An unknown answer still blocks uploads until verified, without claiming the host is outdated.
  const hostTakes = environmentId === null || hostTakesComments
  const { id, gone, title } = item.chat
  const itemTarget =
    environmentId === null || hostTakesStaging ? botItemAttachmentTarget(item.uid) : null
  const access = useMemo((): Omit<BotItemCommentAttachments, 'hostNotice'> => {
    if (!hostTakes) {
      const host = hostLabel ?? t('bots.items.comment.thisServer', 'This server')
      return {
        session: null,
        blocked: hostVerified
          ? t(
              'bots.items.comment.hostTooOld',
              '{{host}} needs an update to attach files to comments.',
              { host }
            )
          : t(
              'bots.groups.attachmentsHostUnreachable',
              "Can't reach {{host}}. Check that it's online and connected, then try again.",
              { host }
            )
      }
    }
    if (!itemTarget && gone) {
      return {
        session: null,
        blocked: t(
          'bots.items.comment.chatDeleted',
          "{{chat}} was deleted, so files can't be attached here.",
          { chat: title ?? t('bots.items.chatFallback', 'Chat') }
        )
      }
    }
    if (!target) {
      return { session: null, blocked: null }
    }
    return {
      session: { sessionId: itemTarget ?? id, runtimeEnvironmentId: environmentId },
      blocked: null
    }
  }, [environmentId, gone, hostLabel, hostTakes, hostVerified, id, itemTarget, t, target, title])
  // An outage blocks new files but keeps the session that already-attached ones upload through.
  return { ...access, blocked: hostNotice?.text ?? access.blocked, hostNotice }
}

/** Pastes say why nothing attaches where the item's chat can't take files. */
export function useBotItemAttachmentOwner(
  blocked: string | null,
  ownerOfSession: () => NativeChatAttachmentOwner
): () => NativeChatAttachmentOwner {
  return useCallback(
    (): NativeChatAttachmentOwner =>
      blocked ? { kind: 'not-ready', notice: blocked } : ownerOfSession(),
    [blocked, ownerOfSession]
  )
}
