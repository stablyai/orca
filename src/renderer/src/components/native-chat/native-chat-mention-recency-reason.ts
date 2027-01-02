import type { Translate } from '@/i18n/use-translate'
import type {
  NativeChatMentionRecencyReason,
  NativeChatMentionRecencySnapshot
} from '#shared/native-chat/input/native-chat-mention-recency'
import type { NativeChatRoomMemberMatch } from '#shared/native-chat/input/native-chat-room-mentions'
import {
  nativeChatMentionValue,
  type NativeChatComposerRoom
} from './composer/native-chat-composer-types'

const MINUTE_MS = 60_000
const HOUR_MINUTES = 60
const DAY_HOURS = 24

/** Formats a short localized reason for a Recent mention row, e.g. "chatted 2m ago" / "mentioned 5m ago". */
export function formatNativeChatMentionRecencyReason(
  reason: NativeChatMentionRecencyReason | undefined,
  now: number,
  t: Translate
): string | undefined {
  if (!reason || !Number.isFinite(reason.at) || reason.at <= 0) {
    return undefined
  }
  const deltaMs = Math.max(0, now - reason.at)
  if (deltaMs < MINUTE_MS) {
    return reason.kind === 'chatted'
      ? t('components.native-chat.composer.recentChattedJustNow', 'chatted just now')
      : t('components.native-chat.composer.recentMentionedJustNow', 'mentioned just now')
  }
  const minutes = Math.floor(deltaMs / MINUTE_MS)
  if (minutes < HOUR_MINUTES) {
    return reason.kind === 'chatted'
      ? t('components.native-chat.composer.recentChattedMinutesAgo', 'chatted {{minutes}}m ago', {
          minutes
        })
      : t(
          'components.native-chat.composer.recentMentionedMinutesAgo',
          'mentioned {{minutes}}m ago',
          { minutes }
        )
  }
  const hours = Math.floor(minutes / HOUR_MINUTES)
  if (hours < DAY_HOURS) {
    return reason.kind === 'chatted'
      ? t('components.native-chat.composer.recentChattedHoursAgo', 'chatted {{hours}}h ago', {
          hours
        })
      : t('components.native-chat.composer.recentMentionedHoursAgo', 'mentioned {{hours}}h ago', {
          hours
        })
  }
  const days = Math.floor(hours / DAY_HOURS)
  return reason.kind === 'chatted'
    ? t('components.native-chat.composer.recentChattedDaysAgo', 'chatted {{days}}d ago', { days })
    : t('components.native-chat.composer.recentMentionedDaysAgo', 'mentioned {{days}}d ago', {
        days
      })
}

/** Maps each Recent row's menu value to its formatted localized reason using the open-picker snapshot clock. */
export function buildNativeChatMentionRecencyReasons(
  room: NativeChatComposerRoom | undefined,
  matches: readonly NativeChatRoomMemberMatch[] | undefined,
  recentCount: number,
  snapshot: NativeChatMentionRecencySnapshot,
  t: Translate
): ReadonlyMap<string, string> | undefined {
  if (!room || !matches || recentCount <= 0) {
    return undefined
  }
  const labels = new Map<string, string>()
  for (const match of matches.slice(0, recentCount)) {
    const member = room.mentions.find((entry) => nativeChatMentionValue(entry) === match.value)
    if (!member) {
      continue
    }
    const label = formatNativeChatMentionRecencyReason(
      snapshot.reasons.get(member.recentKey ?? member.name),
      snapshot.now,
      t
    )
    if (label) {
      labels.set(match.value, label)
    }
  }
  return labels.size > 0 ? labels : undefined
}
