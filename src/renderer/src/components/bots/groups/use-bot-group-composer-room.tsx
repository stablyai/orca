import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Users } from 'lucide-react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { botRefKey, botTarget } from '@/lib/bot-hosts'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { Bot } from '../../../../../shared/bot-types'
import { smartReplyWindow, smartReplyPlan } from '#shared/bots/groups/bot-group-smart-replies'
import type { BotGroupMessage } from '#shared/bots/groups/bot-group'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  botGroupDraftAudience,
  botGroupQuotedReplyDraft,
  botGroupSingleRecipient,
  formatBotGroupAudience
} from '../../../../../shared/bots/groups/bot-group-mentions'
import { useNativeChatReplyTarget } from '@/store/native-chat/replies/native-chat-reply-target'
import { nativeChatStructuredPrompt } from '../../native-chat/composer/submit/native-chat-structured-composer-dispatch'
import type { NativeChatComposerRoom } from '../../native-chat/composer/native-chat-composer-types'
import type { NativeChatComposerNotice } from '../../native-chat/composer/controls/native-chat-composer-notice'
import { useNativeChatHostOutage } from '../../native-chat/host-access/use-native-chat-host-outage'
import { useNativeChatHostOutageNotice } from '../../native-chat/host-access/use-native-chat-host-outage-notice'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { BotAvatar } from '../avatars/BotAvatar'
import { BotGroupReplyPicker } from './BotGroupReplyPicker'

/** The group composer's room: `@` lists members, and who would answer the current draft. */
export function useBotGroupComposerRoom(
  draftScope: string,
  group: BotGroup | undefined,
  bots: readonly Bot[],
  messages: readonly BotGroupMessage[],
  onGroupChange: (group: BotGroup) => void
): {
  room: NativeChatComposerRoom | undefined
  mentionNames: string[]
  recipientId: string | null
  localBots: readonly Bot[]
} {
  const t = useTranslate()
  const subscribeDraft = useCallback(
    (listener: () => void) => subscribeToNativeChatComposerDraft(draftScope, listener),
    [draftScope]
  )
  const replyBotId = useNativeChatReplyTarget(draftScope)?.groupBotId
  const localBots = useMemo(
    () =>
      bots.filter(
        (bot) =>
          bot.hostId === group?.hostId && group.members.some((member) => member.botId === bot.id)
      ),
    [bots, group]
  )
  // A quoted reply is addressed as it is sent, so Cancel takes the address with it.
  const sentDraft = useCallback(
    (draft: string): string | null =>
      group && replyBotId ? botGroupQuotedReplyDraft(replyBotId, draft, group, localBots) : draft,
    [group, localBots, replyBotId]
  )
  const followUp =
    group?.hostId === 'local' &&
    !isWebClientLocation() &&
    group.replyMode.kind === 'mentions' &&
    group.replyMode.smart
      ? smartReplyWindow(messages)
      : null
  const deadline = followUp?.deadline
  const subscribeDeadline = useCallback(
    (notify: () => void) => {
      if (!deadline || deadline <= Date.now()) {
        return () => {}
      }
      const timer = setTimeout(notify, deadline - Date.now())
      return () => clearTimeout(timer)
    },
    [deadline]
  )
  // The label and the constraint passed to Send must share one snapshot until React repaints.
  const previewStart = useSyncExternalStore(subscribeDeadline, () => {
    const now = Date.now()
    return followUp && now >= followUp.start && now < followUp.deadline ? followUp.start : null
  })
  const images = useSyncExternalStore(
    subscribeDraft,
    () => readNativeChatComposerDraft(draftScope).images
  )
  const smart = useCallback(
    (text: string) =>
      group?.hostId === 'local' && !isWebClientLocation() && !replyBotId
        ? smartReplyPlan(
            group,
            localBots,
            previewStart === null ? [] : messages,
            nativeChatStructuredPrompt(text, images),
            previewStart ?? 0,
            images.length > 0
          )
        : null,
    [previewStart, group, localBots, messages, replyBotId, images]
  )
  // Model and permission controls belong to one bot, so they show only while exactly one would answer.
  const recipientId = useSyncExternalStore(subscribeDraft, () => {
    const draft = sentDraft(readNativeChatComposerDraft(draftScope).text)
    return group && draft !== null
      ? (smart(draft)?.pick?.id ?? botGroupSingleRecipient(draft, group, localBots))
      : null
  })
  // This computer's members, then bots on paired computers as the room saved them.
  const memberBots = useMemo(
    () => [
      ...localBots,
      ...(group?.remoteMembers ?? []).map((member) => ({
        id: member.botId,
        hostId: toRuntimeExecutionHostId(member.environmentId),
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
        replies: {
          label: (draft) => {
            const text = sentDraft(draft)
            const audience =
              text === null ? 'invalid' : botGroupDraftAudience(text, group, localBots)
            if (
              text !== null &&
              audience !== 'invalid' &&
              !audience.addressed &&
              group.hostId === 'local' &&
              !isWebClientLocation() &&
              group.replyMode.kind === 'mentions' &&
              group.replyMode.smart
            ) {
              const pick = smart(text)?.pick
              return pick
                ? t('bots.groups.smartTo', 'Smart · {{name}}', { name: pick.name })
                : t('bots.groups.smart', 'Smart replies')
            }
            return formatBotGroupAudience(audience, group, localBots, t)
          },
          render: (label) => (
            <BotGroupReplyPicker
              group={group}
              bots={localBots}
              label={label}
              onChange={changeGroup}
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
            icon: <Users className="size-5 shrink-0 p-0.5 text-muted-foreground" />
          }
        ],
        placeholder: t('bots.groups.composerPlaceholder', 'Message the group, @ to mention a bot'),
        holdsContextUsage: true
      },
    [changeGroup, group, localBots, memberBots, sentDraft, smart, t]
  )
  return { room, mentionNames, recipientId, localBots }
}

const NO_NOTICES: readonly NativeChatComposerNotice[] = []

/** The room composer's one line per cause: the host's outage, else the room's last error, which a regained host clears. */
export function useBotGroupRoomNotices(group: BotGroup | undefined) {
  const [error, setError] = useState<string | null>(null)
  const target = group ? botTarget(group) : null
  const outage = useNativeChatHostOutage(target)
  const outageNotice = useNativeChatHostOutageNotice(outage)
  const environmentId = target ? runtimeTargetEnvironmentId(target) : null
  useEffect(
    () =>
      environmentId === null
        ? undefined
        : subscribeRuntimeHostContactRegained(environmentId, () => setError(null)),
    [environmentId]
  )
  const notices = useMemo(
    (): readonly NativeChatComposerNotice[] =>
      outageNotice
        ? [outageNotice]
        : error
          ? [{ key: 'bot-group-error', kind: 'error', text: error }]
          : NO_NOTICES,
    [error, outageNotice]
  )
  return { notices, setError }
}
