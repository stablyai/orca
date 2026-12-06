// One row of the Items tab: its status glyph (a check circle while selecting), number and title, the
// bot's question under a Needs you row, the unseen dot and its age (a snoozed row's wake time); and the
// floating bar while rows are checked.
import { useRef, type ReactNode, type RefObject } from 'react'
import type { HostInstance } from 'react-native'
import { Circle, CircleCheck, CircleHelp, X } from 'lucide-react-native'
import {
  botItemActivityAt,
  formatBotItemNumber,
  isBotItemLive,
  type BotItem
} from '../../../../src/shared/bots/bot-items'
import { botItemStatusName } from '../../../../src/shared/bots/bot-item-status-name'
import { botItemQuestionLine } from '../../../../src/shared/bots/bot-item-ask'
import { ListRow } from '../../components/list/ListGroup'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import { MobileBotItemStatusIcon } from './MobileBotItemStatusIcon'
import { formatPhoneSnoozeTime } from './bot-item-snooze-time'
import { MobileBotAvatar } from '../MobileBotAvatar'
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
  answers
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
  /** In a group's list: the bot the item is from, named under its title. */
  owner?: { name: string; avatar: MobileBotAvatarSource }
  /** Under a Needs you row: its question's answers, given what opens the item. */
  answers?: (open: () => void) => ReactNode
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const anchor = useRef<HostInstance>(null)
  const asking = !stale && !snoozed && item.status === 'needs_you'
  // Only Needs you and Waiting have a second line, the bot's question or what it waits on; In
  // progress's spinner is its live signal.
  const question = asking
    ? itemQuestionLine(item, t)
    : !snoozed && item.status === 'waiting'
      ? item.wait?.text
      : undefined
  return (
    <View ref={anchor} collapsable={false}>
      <ListRow
        title={item.title}
        titlePrefix={formatBotItemNumber(item.number)}
        emphasis="content"
        strong={unseen}
        subtitle={owner ? undefined : question}
        subtitleLines={answers ? 3 : 1}
        detail={
          owner ? (
            <MobileBotItemOwnerLine owner={owner} line={question} lines={answers ? 3 : 1} />
          ) : undefined
        }
        leading={
          checked === null ? (
            asking ? (
              // Needs you's own glyph, as its other asks draw theirs.
              <Icon icon={CircleHelp} size={20} color={colors.warningText} />
            ) : (
              <MobileBotItemStatusIcon
                status={item.status}
                live={isBotItemLive(item)}
                stale={stale || snoozed}
              />
            )
          ) : (
            <Icon
              icon={checked ? CircleCheck : Circle}
              size={20}
              color={checked ? colors.foreground : colors.mutedForeground}
            />
          )
        }
        accessory={
          <View className="flex-row items-center gap-2">
            {unseen ? <View className="size-1.5 rounded-full bg-foreground" /> : null}
            <Text variant="footnote" tone="muted">
              {snoozed && item.snoozedUntil !== null
                ? t('bots.items.snooze.rowUntil', 'until {{when}}', {
                    when: formatPhoneSnoozeTime(item.snoozedUntil, now, intlLocale)
                  })
                : formatTimeAgo(botItemActivityAt(item, now), now, t)}
            </Text>
          </View>
        }
        disabled={disabled && checked === null}
        accessibilityRole={checked === null ? 'button' : 'checkbox'}
        accessibilityLabel={
          checked === null
            ? `${formatBotItemNumber(item.number)} ${item.title}, ${botItemStatusName(item.status, t)}`
            : t('bots.items.row.select', 'Select {{title}}', { title: item.title })
        }
        onPress={onPress}
        onLongPress={() => onLongPress(anchor)}
      />
      {answers?.(onPress)}
    </View>
  )
}

/** What a Needs you item asks: its one question, or how many when it asks several. */
function itemQuestionLine(item: BotItem, t: Translate): string | undefined {
  const decisions = item.question?.decisions ?? []
  if (decisions.length > 1) {
    return t('bots.needs.questions', '{{count}} questions', { count: decisions.length })
  }
  const text = decisions[0]?.question ?? item.question?.text
  return text ? botItemQuestionLine(text) : undefined
}

/** A row's age in an agent's lists (items, asks, chats): meta, muted, in the trailing slot. */
export function MobileBotRowAge({ at, now }: { at: number; now: number }) {
  const t = useMobileTranslation()
  return (
    <Text variant="footnote" tone="muted">
      {formatTimeAgo(at, now, t)}
    </Text>
  )
}

/** In a group's list: the member a row is from, its face and name, then the row's own line. */
export function MobileBotItemOwnerLine({
  owner,
  line,
  lines = 1
}: {
  owner: { name: string; avatar: MobileBotAvatarSource }
  line?: string
  lines?: number
}) {
  return (
    <View className="flex-row items-center gap-1">
      <MobileBotAvatar avatar={owner.avatar} size={16} />
      <Text variant="subhead" tone="muted" className="shrink" numberOfLines={lines}>
        {line ? `${owner.name} · ${line}` : owner.name}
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
  const t = useMobileTranslation()
  return (
    <View className="absolute right-3 bottom-0 left-3 flex-row items-center gap-2 rounded-xl bg-popover py-1 pr-1 pl-4 shadow-menu">
      <Text className="flex-1">{t('bots.items.selected', '{{count}} selected', { count })}</Text>
      <Button label={t('bots.items.pill.moveTo', 'Move to')} size="sm" onPress={onMove} />
      <IconButton
        icon={X}
        accessibilityLabel={t('bots.items.pill.clear', 'Clear selection')}
        onPress={onClear}
      />
    </View>
  )
}
