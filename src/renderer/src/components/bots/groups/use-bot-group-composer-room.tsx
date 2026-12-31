import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Users } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { botRefKey, botTarget } from '@/lib/bot-hosts'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { BOTS_GROUP_MENTION_PUNCTUATION_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { Bot } from '../../../../../shared/bot-types'
import { backendRoleMessages } from '#shared/backend/backend-service-constants'
import { countActiveLocalOrchestrationBots, type BotGroup } from '#shared/bots/groups/bot-group'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  botGroupDraftAudience,
  botGroupQuotedReplyDraft,
  botGroupSingleRecipient,
  formatBotGroupAudience
} from '../../../../../shared/bots/groups/bot-group-mentions'
import { useNativeChatReplyTarget } from '@/store/native-chat/replies/native-chat-reply-target'
import type { NativeChatComposerRoom } from '../../native-chat/composer/native-chat-composer-types'
import type { NativeChatComposerNotice } from '../../native-chat/composer/controls/native-chat-composer-notice'
import { useOrcaAway } from '@/runtime/orca-away/orca-away-status'
import { useNativeChatHostOutage } from '../../native-chat/host-access/use-native-chat-host-outage'
import { useNativeChatHostOutageNotice } from '../../native-chat/host-access/use-native-chat-host-outage-notice'
import { subscribeToNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { readNativeChatDraftCache } from '@/store/native-chat/drafts/native-chat-draft-views'
import { BotAvatar } from '../avatars/BotAvatar'
import { BotGroupOrchestrationPicker } from './BotGroupOrchestrationPicker'
import { BotGroupReplyPicker } from './BotGroupReplyPicker'

/** The room as its host reads a post's mentions. */
function useBotGroupAsHostReads(group: BotGroup | undefined): BotGroup | undefined {
  const target = group ? botTarget(group) : null
  const remote = target !== null && runtimeTargetEnvironmentId(target) !== null
  const capability = useStructuredAgentSessionHostCapabilityState(
    remote ? target : null,
    BOTS_GROUP_MENTION_PUNCTUATION_RUNTIME_CAPABILITY,
    true
  )
  const legacyMentionEnds = remote && capability !== 'supported'
  return useMemo(
    () => (group && legacyMentionEnds ? { ...group, legacyMentionEnds } : group),
    [group, legacyMentionEnds]
  )
}

/** The group composer's room: `@` lists members, and who would answer the current draft. */
export function useBotGroupComposerRoom(
  draftScope: string,
  shownGroup: BotGroup | undefined,
  bots: readonly Bot[],
  onGroupChange: (group: BotGroup) => void
): {
  room: NativeChatComposerRoom | undefined
  composerGroup: BotGroup | undefined
  mentionNames: string[]
  recipientId: string | null
  localBots: readonly Bot[]
} {
  const group = useBotGroupAsHostReads(shownGroup)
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
  // Model and permission controls belong to one bot, so they show only while exactly one would answer.
  const recipientId = useSyncExternalStore(subscribeDraft, () => {
    const draft = sentDraft(readNativeChatDraftCache(draftScope))
    return group && draft !== null ? botGroupSingleRecipient(draft, group, localBots) : null
  })
  // Orchestration controls apply only when the current draft targets two or more active local bots.
  const showOrchestrationPicker = useSyncExternalStore(subscribeDraft, () => {
    const draft = sentDraft(readNativeChatDraftCache(draftScope))
    if (!group || draft === null) {
      return false
    }
    const audience = botGroupDraftAudience(draft, group, localBots)
    return (
      audience !== 'invalid' &&
      countActiveLocalOrchestrationBots(group, localBots, audience.ids) >= 2
    )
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
            return formatBotGroupAudience(audience, group, localBots, t)
          },
          render: (label, focusComposer) => (
            <div className="flex min-w-0 items-center gap-0.5">
              <BotGroupReplyPicker
                group={group}
                bots={localBots}
                label={label}
                onChange={changeGroup}
                focusComposer={focusComposer}
              />
              {showOrchestrationPicker ? (
                <BotGroupOrchestrationPicker
                  group={group}
                  bots={localBots}
                  onChange={changeGroup}
                  focusComposer={focusComposer}
                />
              ) : null}
            </div>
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
    [changeGroup, group, localBots, memberBots, sentDraft, showOrchestrationPicker, t]
  )
  return { room, composerGroup: group, mentionNames, recipientId, localBots }
}

/** A read that failed only because Orca stopped; a message's refusal has its own words. */
const isOrcaLossText = (text: string | null): boolean =>
  text !== null && Object.values(backendRoleMessages('runtime')).some((loss) => text.includes(loss))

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
  const orcaAway = useOrcaAway()
  useEffect(
    () => (orcaAway ? () => setError((text) => (isOrcaLossText(text) ? null : text)) : undefined),
    [orcaAway]
  )
  const notices = useMemo(
    (): readonly NativeChatComposerNotice[] =>
      outageNotice
        ? [outageNotice]
        : error && !(orcaAway && isOrcaLossText(error))
          ? [{ key: 'bot-group-error', kind: 'error', text: error }]
          : NO_NOTICES,
    [error, orcaAway, outageNotice]
  )
  return { notices, setError }
}
