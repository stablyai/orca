// The item page's header: the item's number as its title until the page's own title scrolls away, then
// that title; its status under it, and "4 of 6" too while the step row under the box is hidden. Tapping
// the title goes back to the top.
import type { ReactNode } from 'react'
import {
  formatBotItemNumber,
  isBotItemLive,
  type BotItem
} from '../../../../src/shared/bots/items/bot-items'
import { botItemStatusName } from '../../../../src/shared/bots/items/bot-item-status-name'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileBotItemStatusIcon } from './MobileBotItemStatusIcon'
import type { PhoneBotItemStepper } from './use-phone-bot-item-walk'

export function MobileBotItemPageHeader({
  item,
  stepper,
  steps,
  titleScrolledAway = false,
  direct,
  onBack,
  onTitlePress
}: {
  /** Null while it loads or when it couldn't be read. */
  item: BotItem | null
  /** Only while the step row is hidden, so the place isn't shown twice. */
  stepper: PhoneBotItemStepper | null
  /** The step row's place in the side strip. */
  steps?: ReactNode
  titleScrolledAway?: boolean
  /** Opened with no list behind it, so Back names none. */
  direct: boolean
  onBack: () => void
  onTitlePress?: () => void
}) {
  const t = useMobileTranslation()
  const subtitle = [
    item ? botItemStatusName(item.status, t) : null,
    stepper
      ? t('bots.items.view.placeOf', '{{index}} of {{total}}', {
          index: stepper.index,
          total: stepper.total
        })
      : null
  ]
    .filter((part) => part !== null)
    .join(' · ')
  const numberTitle = item ? formatBotItemNumber(item.number) : t('bots.items.view.title', 'Item')
  return (
    <SheetHeader
      title={item && titleScrolledAway ? item.title : numberTitle}
      // "#528" alone is read as "number 528"; say what it numbers.
      titleAccessibilityLabel={
        item && !titleScrolledAway
          ? t('bots.items.view.numberLabel', 'Item {{number}}', { number: item.number })
          : undefined
      }
      subtitle={subtitle || undefined}
      subtitleLeading={
        item ? (
          <MobileBotItemStatusIcon status={item.status} live={isBotItemLive(item)} />
        ) : undefined
      }
      onTitlePress={onTitlePress}
      trailingButtons={steps ?? undefined}
      onBack={{
        label: direct
          ? t('common.back', 'Back')
          : t('bots.panel.backTo', 'Back to {{name}}', { name: t('bots.items.tab', 'Items') }),
        onPress: onBack
      }}
    />
  )
}
