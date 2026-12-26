// One row of the Items tab: its status glyph (a check circle while selecting), number and title, the
// bot's question under a Needs you row, the unseen dot and its age (a snoozed row's wake time); and the
// floating bar while rows are checked.
import { memo, useMemo, useRef, type ReactNode, type RefObject } from 'react'
import { Pressable, Text, View, type HostInstance } from 'react-native'
import { Circle, CircleCheck, CircleHelp, X } from 'lucide-react-native'
import {
  botItemActivityAt,
  formatBotItemNumber,
  isBotItemLive,
  type BotItem
} from '../../../../src/shared/bots/items/bot-items'
import { botItemStatusName } from '../../../../src/shared/bots/items/bot-item-status-name'
import { botItemQuestionLine } from '../../../../src/shared/bots/items/bot-item-ask'
import { stripSentImagePromptMarkers } from '../../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { LIST_LEADING_INSET, LIST_ROW_PADDING, ListRow } from '../../components/list/ListGroup'
import { useTimeAgo } from '../../hooks/use-time-ago'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { feedback, radii, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import { MobileBotItemImageThumb } from './MobileBotItemImageThumb'
import { MobileBotItemStatusIcon } from './MobileBotItemStatusIcon'
import { MobileBotItemWorkLinks } from './MobileBotItemWorkLinks'
import { formatPhoneSnoozeTime } from './bot-item-snooze-time'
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
  /** Under a Needs you row: its question's answers, given what opens the item. */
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
  const subtitleLines = answers ? 3 : asking ? 2 : 1
  const Check = checked ? CircleCheck : Circle
  return (
    <View ref={anchor} collapsable={false}>
      <ListRow
        title={item.title}
        titlePrefix={formatBotItemNumber(item.number)}
        emphasis="content"
        strong={unseen}
        subtitle={owner ? undefined : question}
        subtitleLines={subtitleLines}
        detail={
          owner ? (
            <MobileBotItemOwnerLine owner={owner} line={question} lines={subtitleLines} />
          ) : undefined
        }
        leading={
          checked === null ? (
            asking ? (
              // Needs you's own glyph, as its other asks draw theirs.
              <CircleHelp size={17} strokeWidth={2.1} color={colors.agentQuestion} />
            ) : (
              <MobileBotItemStatusIcon
                status={item.status}
                live={isBotItemLive(item)}
                stale={stale || snoozed}
              />
            )
          ) : (
            <Check
              size={18}
              color={checked ? colors.textPrimary : colors.textMuted}
              strokeWidth={2}
            />
          )
        }
        accessory={
          <View style={askImages ? styles.trailingWithThumb : styles.trailing}>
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
            {askImages ? (
              <MobileBotItemImageThumb
                images={askImages}
                source={imageSource}
                size={40}
                visible={listVisible && !disabled}
              />
            ) : null}
          </View>
        }
        disabled={disabled && checked === null}
        accessibilityRole={checked === null ? 'button' : 'checkbox'}
        accessibilityLabel={`${
          checked === null
            ? `${formatBotItemNumber(item.number)} ${item.title}, ${botItemStatusName(item.status, t)}`
            : t('bots.items.row.select', 'Select {{title}}', { title: item.title })
        }${owner?.source ? `, ${owner.source}` : ''}`}
        onPress={onPress}
        onLongPress={() => onLongPress(anchor)}
      />
      {asking ? <MobileBotItemWorkLinks links={item.links} style={styles.workLinks} /> : null}
      {answers?.(onPress)}
    </View>
  )
}

/** What a Needs you item asks: its first question (with count when several), else its prose. */
export function itemQuestionLine(item: BotItem, t: Translate): string | undefined {
  const imageCount = item.question?.images?.length ?? 0
  const plain = (raw: string) => botItemQuestionLine(stripSentImagePromptMarkers(raw, imageCount))
  const decisions = item.question?.decisions ?? []
  if (decisions.length > 1) {
    const first = plain(decisions[0]!.question)
    return first
      ? t('bots.needs.questionWithCount', '{{question}} · {{count}} questions', {
          question: first,
          count: decisions.length
        })
      : t('bots.needs.questions', '{{count}} questions', { count: decisions.length })
  }
  const decisionText = decisions[0]?.question
  if (decisionText) {
    const line = plain(decisionText)
    if (line) {
      return line
    }
  }
  const prose = item.question?.text ? plain(item.question.text) : ''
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
  line,
  lines = 1
}: {
  owner: { name: string; avatar: MobileBotAvatarSource; source?: string }
  line?: string
  lines?: number
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.owner}>
      <MobileBotAvatar avatar={owner.avatar} size={14} />
      <Text style={styles.ownerText} numberOfLines={lines}>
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

/** The floating bar while rows are checked: "N selected · Move to · ×". */
export function MobileBotItemSelectionBar({
  count,
  onMove,
  onClear
}: {
  count: number
  onMove: () => void
  onClear: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.bar}>
      <Text style={styles.barCount}>
        {t('bots.items.selected', '{{count}} selected', { count })}
      </Text>
      <Pressable
        onPress={onMove}
        accessibilityRole="button"
        style={({ pressed }) => [styles.barMove, pressed && styles.pressed]}
      >
        <Text style={styles.barMoveText}>{t('bots.items.pill.moveTo', 'Move to')}</Text>
      </Pressable>
      <Pressable
        onPress={onClear}
        accessibilityRole="button"
        accessibilityLabel={t('bots.items.pill.clear', 'Clear selection')}
        hitSlop={8}
        style={({ pressed }) => [styles.barClear, pressed && styles.pressed]}
      >
        <X size={16} color={colors.textSecondary} strokeWidth={2.2} />
      </Pressable>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  trailing: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  // Tucked under the question, from the title's start, apart from the answers below.
  workLinks: {
    marginTop: -spacing.sm,
    paddingLeft: LIST_LEADING_INSET,
    paddingRight: LIST_ROW_PADDING,
    paddingBottom: spacing.sm
  },
  trailingWithThumb: { alignItems: 'flex-end', gap: spacing.xs },
  owner: { flexDirection: 'row', alignItems: 'center', gap: spacing.xsm },
  ownerText: { ...type.rowSubtitle, flexShrink: 1, color: colors.textSecondary },
  ownerSource: { color: colors.textPrimary, fontWeight: '500' },
  age: { ...type.meta, color: colors.textMuted },
  bar: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.sm,
    paddingVertical: spacing.sm,
    borderRadius: radii.floating,
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  barCount: { flex: 1, fontSize: typography.bodySize, color: colors.textPrimary },
  barMove: {
    paddingHorizontal: spacing.md,
    minHeight: 32,
    justifyContent: 'center',
    borderRadius: radii.pill,
    backgroundColor: colors.textPrimary
  },
  barMoveText: { fontSize: typography.bodySize, fontWeight: '600', color: colors.bgBase },
  barClear: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: feedback.pressedOpacity },
  unseen: {
    width: 6,
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.textPrimary
  }
}))
