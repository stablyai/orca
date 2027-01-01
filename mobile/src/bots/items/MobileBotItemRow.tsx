// One row of the Items tab: its status glyph (a check circle while selecting), number and title, or a
// Needs you item's card with the bot's question, the unseen dot and its age (a snoozed row's wake time).
import { memo, useMemo, useRef, type ReactNode, type RefObject } from 'react'
import { Text, View, type HostInstance } from 'react-native'
import { Circle, CircleCheck } from 'lucide-react-native'
import {
  botItemActivityAt,
  formatBotItemNumber,
  isBotItemLive,
  type BotItem
} from '#shared/bots/items/bot-items'
import { botItemStatusName } from '#shared/bots/items/bot-item-status-name'
import { botItemQuestionLine } from '#shared/bots/items/bot-item-ask'
import { stripSentImagePromptMarkers } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { ListRow } from '../../components/list/ListGroup'
import { useTimeAgo } from '../../hooks/use-time-ago'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import { MobileBotItemImageThumb } from './MobileBotItemImageThumb'
import { MobileBotNeedsYouCard, OPENED_LEAD_LINES } from './MobileBotNeedsYouCard'
import { MobileBotItemStatusIcon } from './MobileBotItemStatusIcon'
import { formatPhoneSnoozeTime } from './bot-item-snooze-time'
import { askContextPreview } from './bot-item-ask-context'
import { MobileBotAvatar } from '../avatars/MobileBotAvatar'
import type { MobileBotAvatarSource } from '../host-bot-row-facts'

export function MobileBotItemRow({
  item,
  stale,
  snoozed = false,
  unseen,
  checked,
  now,
  disabled,
  onPress,
  onLongPress,
  owner,
  answers,
  client = null,
  listVisible = true
}: {
  item: BotItem
  stale: boolean
  /** In the Snoozed group: grey like Stale, its wake time where the age goes. */
  snoozed?: boolean
  unseen: boolean
  /** Selecting: whether this row is checked; null otherwise. */
  checked: boolean | null
  now: number
  disabled: boolean
  onPress: () => void
  /** The row, for a menu to hang from. */
  onLongPress: (anchor: RefObject<HostInstance | null>) => void
  /** In a group's list: the bot the item is from, named under its title, with optional outside source. */
  owner?: { name: string; avatar: MobileBotAvatarSource; source?: string }
  /** On a Needs you card: its question's answers, given what opens the item. */
  answers?: (open: () => void) => ReactNode
  /** Host client for loading Needs-you ask image thumbnails when attached. */
  client?: RpcClient | null
  /** False while the list is covered or hidden: skips thumbnail reads and releases base64 URIs. */
  listVisible?: boolean
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const anchor = useRef<HostInstance>(null)
  const asking = !stale && !snoozed && item.status === 'needs_you'
  const askImages = asking && item.question?.images?.length ? item.question.images : null
  const hasAskImages = askImages !== null
  const imageSource = useMemo(
    () => (hasAskImages && client ? { client, worktreeId: '' } : null),
    [hasAskImages, client]
  )
  // Only Needs you and Waiting have a second line, the bot's question or what it waits on; In
  // progress's spinner is its live signal.
  const question = asking
    ? itemQuestionLine(item, t)
    : !snoozed && item.status === 'waiting'
      ? item.wait?.text
      : undefined
  const Check = checked ? CircleCheck : Circle
  const check =
    checked === null ? undefined : (
      <Check size={18} color={checked ? colors.textPrimary : colors.textMuted} strokeWidth={2} />
    )
  const age = (
    <View style={styles.trailing}>
      {unseen ? <View style={styles.unseen} /> : null}
      <Text style={styles.age}>
        {snoozed && item.snoozedUntil !== null
          ? t('bots.items.snooze.rowUntil', 'until {{when}}', {
              when: formatPhoneSnoozeTime(item.snoozedUntil, now, intlLocale)
            })
          : formatTimeAgo(botItemActivityAt(item, now), now, t)}
      </Text>
    </View>
  )
  const accessibilityLabel = `${
    checked === null
      ? `${formatBotItemNumber(item.number)} ${item.title}, ${botItemStatusName(item.status, t)}`
      : t('bots.items.row.select', 'Select {{title}}', { title: item.title })
  }${owner?.source ? `, ${owner.source}` : ''}`
  if (asking) {
    const lead = question ?? item.title
    const gist = itemQuestionGist(item, lead)
    return (
      <MobileBotNeedsYouCard
        anchorRef={anchor}
        owner={owner ? <MobileBotItemOwnerLine owner={owner} /> : undefined}
        context={
          question
            ? `${formatBotItemNumber(item.number)} ${item.title}`
            : formatBotItemNumber(item.number)
        }
        lead={lead}
        gist={gist}
        leadLines={item.question?.decisions?.length ? undefined : OPENED_LEAD_LINES}
        leading={check}
        trailing={age}
        media={
          askImages ? (
            <MobileBotItemImageThumb
              images={askImages}
              source={imageSource}
              size={48}
              visible={listVisible && !disabled}
            />
          ) : undefined
        }
        disabled={disabled && checked === null}
        checked={checked}
        accessibilityLabel={[accessibilityLabel, question, gist].filter(Boolean).join(', ')}
        onPress={onPress}
        onLongPress={() => onLongPress(anchor)}
      >
        {answers?.(onPress)}
      </MobileBotNeedsYouCard>
    )
  }
  return (
    <View ref={anchor} collapsable={false}>
      <ListRow
        title={item.title}
        titlePrefix={formatBotItemNumber(item.number)}
        emphasis="content"
        strong={unseen}
        subtitle={owner ? undefined : question}
        subtitleLines={1}
        detail={owner ? <MobileBotItemOwnerLine owner={owner} line={question} /> : undefined}
        leading={
          check ?? (
            <MobileBotItemStatusIcon
              status={item.status}
              live={isBotItemLive(item)}
              stale={stale || snoozed}
            />
          )
        }
        accessory={age}
        disabled={disabled && checked === null}
        accessibilityRole={checked === null ? 'button' : 'checkbox'}
        accessibilityLabel={accessibilityLabel}
        onPress={onPress}
        onLongPress={() => onLongPress(anchor)}
      />
    </View>
  )
}

function plainQuestion(raw: string, imageCount: number): string {
  return botItemQuestionLine(stripSentImagePromptMarkers(raw, imageCount))
}

function itemQuestionGist(item: BotItem, lead: string): string {
  const { decisions, gist, images } = item.question ?? {}
  if (!gist || !decisions?.length) {
    return ''
  }
  // The localized count belongs to the heading, not the question being compared.
  const imageCount = images?.length ?? 0
  const first = decisions.length > 1 ? plainQuestion(decisions[0]!.question, imageCount) : lead
  return askContextPreview(gist, imageCount, first)
}

/** What a Needs you item asks: its first question (with count when several), else its prose. */
export function itemQuestionLine(item: BotItem, t: Translate): string | undefined {
  const imageCount = item.question?.images?.length ?? 0
  const decisions = item.question?.decisions ?? []
  if (decisions.length > 1) {
    const first = plainQuestion(decisions[0]!.question, imageCount)
    return first
      ? t('bots.needs.questionWithCount', '{{question}} · {{count}} questions', {
          question: first,
          count: decisions.length
        })
      : t('bots.needs.questions', '{{count}} questions', { count: decisions.length })
  }
  const decisionText = decisions[0]?.question
  if (decisionText) {
    const line = plainQuestion(decisionText, imageCount)
    if (line) {
      return line
    }
  }
  const prose = item.question?.text ? plainQuestion(item.question.text, imageCount) : ''
  if (prose) {
    return prose
  }
  return imageCount > 0 ? t('chat.nativeChatProse.attachedImage', 'Attached image') : undefined
}

/** A row's age in an agent's lists (items, asks, chats): meta, muted, in the trailing slot. */
export function MobileBotRowAge({ at, now }: { at: number; now: number }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return <Text style={styles.age}>{formatTimeAgo(at, now, t)}</Text>
}

export const MobileBotChatAge = memo(function MobileBotChatAge({ at }: { at: number }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const age = useTimeAgo(at, t, 60_000)
  return <Text style={styles.age}>{age}</Text>
})

/** In a group's list: the member a row is from, its face and name, optional outside source, then the row's own line. */
export function MobileBotItemOwnerLine({
  owner,
  line
}: {
  owner: { name: string; avatar: MobileBotAvatarSource; source?: string }
  line?: string
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.owner}>
      <MobileBotAvatar avatar={owner.avatar} size={14} />
      <Text style={styles.ownerText} numberOfLines={1}>
        {owner.name}
        {owner.source ? (
          <>
            {' · '}
            <Text style={styles.ownerSource}>{owner.source}</Text>
          </>
        ) : null}
        {line ? ` · ${line}` : null}
      </Text>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  trailing: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  owner: { flexDirection: 'row', alignItems: 'center', gap: spacing.xsm },
  ownerText: { ...type.rowSubtitle, flexShrink: 1, color: colors.textSecondary },
  ownerSource: { color: colors.textPrimary, fontWeight: '500' },
  age: { ...type.meta, color: colors.textMuted },
  unseen: {
    width: 6,
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.accentBlue
  }
}))
