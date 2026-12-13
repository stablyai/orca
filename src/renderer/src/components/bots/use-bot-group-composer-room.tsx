import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { Users } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  botGroupAudience,
  botGroupDraftAudience,
  botGroupReplyDraft,
  botGroupSingleRecipient
} from '../../../../shared/bots/bot-group-mentions'
import { botFailure, botFailureText } from '../../../../shared/bots/bot-failure-copy'
import {
  readNativeChatReplyTarget,
  setNativeChatReplyTarget,
  useNativeChatReplyTarget
} from '../native-chat/composer/reply/native-chat-reply-target'
import type { NativeChatStructuredComposerTransport } from '../native-chat/composer/submit/native-chat-structured-composer-transport'
import type { NativeChatComposerRoom } from '../native-chat/composer/native-chat-composer-types'
import { subscribeToNativeChatComposerDraft } from '../native-chat/drafts/native-chat-composer-draft-store'
import { readNativeChatDraftCache } from '../native-chat/drafts/native-chat-draft-views'
import { BotAvatar } from './BotAvatar'
import { BotGroupReplyPicker } from './BotGroupReplyPicker'

/** The group composer's room: `@` lists members, and who would answer the current draft. */
export function useBotGroupComposerRoom(
  draftScope: string,
  group: BotGroup | undefined,
  bots: readonly Bot[],
  onGroupChange: (group: BotGroup) => void
): {
  room: NativeChatComposerRoom | undefined
  mentionNames: string[]
  recipientId: string | null
  addressReply: NativeChatStructuredComposerTransport['addressReply']
} {
  const t = useTranslate()
  const subscribeDraft = useCallback(
    (listener: () => void) => subscribeToNativeChatComposerDraft(draftScope, listener),
    [draftScope]
  )
  const reply = useNativeChatReplyTarget(draftScope)
  const localBots = useMemo(
    () =>
      bots.filter(
        (bot) =>
          bot.hostId === group?.hostId && group.members.some((member) => member.botId === bot.id)
      ),
    [bots, group]
  )
  // Explicit mentions win. Keep the automatic address out of the editable draft so Cancel removes it.
  const addressedDraft = useCallback(
    (draft: string, botId?: string) => {
      if (!group || !botId) {
        return draft
      }
      const audience = botGroupDraftAudience(draft, group, localBots)
      if (audience === 'invalid' || audience.addressed) {
        return draft
      }
      const addressed = botGroupReplyDraft(botId, draft, group, localBots)
      return addressed !== draft && botGroupSingleRecipient(addressed, group, localBots) === botId
        ? addressed
        : null
    },
    [group, localBots]
  )
  const recipientId = useSyncExternalStore(subscribeDraft, () => {
    const draft = addressedDraft(readNativeChatDraftCache(draftScope), reply?.groupBotId)
    return group && draft !== null ? botGroupSingleRecipient(draft, group, localBots) : null
  })
  // This computer's members, then bots on paired computers as the room saved them.
  const memberBots = useMemo(
    () => [
      ...localBots,
      ...(group?.remoteMembers ?? []).map((member) => ({
        id: member.botId,
        hostId: `runtime:${member.environmentId}` as const,
        name: member.name,
        avatar: member.avatar,
        avatarColor: member.avatarColor,
        avatarOutfit: member.avatarOutfit
      }))
    ],
    [localBots, group]
  )
  // Keyed by the names so transcript markdown keeps its extension across transcript polls.
  const namesKey = memberBots.map((bot) => bot.name).join('\n')
  const mentionNames = useMemo(() => (namesKey ? namesKey.split('\n') : []), [namesKey])
  const changeGroup = useLatestHandler(onGroupChange)
  const room = useMemo<NativeChatComposerRoom | undefined>(
    () =>
      group && {
        replies: (draft) => {
          const text = addressedDraft(draft, reply?.groupBotId)
          return (
            <BotGroupReplyPicker
              group={group}
              bots={localBots}
              draft={text}
              replyBotId={text !== null && text !== draft ? reply?.groupBotId : undefined}
              onChange={(updated) => {
                if (reply?.groupBotId && readNativeChatReplyTarget(draftScope)?.id === reply.id) {
                  setNativeChatReplyTarget(draftScope, { ...reply, groupBotId: undefined })
                }
                changeGroup(updated)
              }}
            />
          )
        },
        mentions: [
          ...memberBots.map((bot) => ({
            name: bot.name,
            recentKey: botRefKey(bot),
            icon: <BotAvatar bot={bot} className="size-5 shrink-0" />
          })),
          {
            name: 'everyone',
            icon: <Users className="size-4 shrink-0 text-muted-foreground" />
          }
        ],
        placeholder: t('bots.groups.composerPlaceholder', 'Message the group, @ to mention a bot')
      },
    [addressedDraft, changeGroup, draftScope, group, localBots, memberBots, reply, t]
  )
  return {
    room,
    mentionNames,
    recipientId,
    addressReply: (draft, botId) => {
      const text = addressedDraft(draft, botId)
      if (text === null) {
        return { error: botFailureText(botFailure('groupMentionUnavailable'), t) }
      }
      if (!group || text === draft) {
        return { text }
      }
      return {
        text,
        checkReplyAddress: (prompt, imageCount) => {
          botGroupAudience(prompt, group, localBots, { imageCount, replyBotId: botId })
        }
      }
    }
  }
}
