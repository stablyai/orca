// The item page's header: the item's number as its title (the heading below is the title alone), "4 of 6 ·
// Needs you" under it, Back to the list, and up and down through it, as the desktop's stepper steps.
import { ChevronDown, ChevronUp } from '../../components/icons/app-icons'
import { formatBotItemNumber, type BotItem } from '../../../../src/shared/bots/bot-items'
import { botItemStatusName } from '../../../../src/shared/bots/bot-item-status-name'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { PhoneBotItemStepper } from './use-phone-bot-item-walk'

export function MobileBotItemPageHeader({
  item,
  stepper,
  online,
  onBack
}: {
  /** Null while it loads or when it couldn't be read. */
  item: Pick<BotItem, 'number' | 'status'> | null
  /** Null when the item opened from elsewhere than the list. */
  stepper: PhoneBotItemStepper | null
  /** Offline, both arrows rest, as on the desktop. */
  online: boolean
  onBack: () => void
}) {
  const t = useMobileTranslation()
  const subtitle = [
    stepper
      ? t('bots.items.view.placeOf', '{{index}} of {{total}}', {
          index: stepper.index,
          total: stepper.total
        })
      : null,
    item ? botItemStatusName(item.status, t) : null
  ]
    .filter((part) => part !== null)
    .join(' · ')
  return (
    <SheetHeader
      title={item ? formatBotItemNumber(item.number) : t('bots.items.view.title', 'Item')}
      // "#528" alone is read as "number 528"; say what it numbers.
      titleAccessibilityLabel={
        item
          ? t('bots.items.view.numberLabel', 'Item {{number}}', { number: item.number })
          : undefined
      }
      subtitle={subtitle || undefined}
      onBack={{
        label: t('bots.panel.backTo', 'Back to {{name}}', { name: t('bots.items.tab', 'Items') }),
        onPress: onBack
      }}
      trailingButtons={
        stepper ? (
          <>
            <NavBarButton
              icon={ChevronUp}
              accessibilityLabel={t('bots.items.view.previous', 'Previous item')}
              onPress={() => stepper.step(-1)}
              disabled={!online || !stepper.canStep(-1)}
            />
            <NavBarButton
              icon={ChevronDown}
              accessibilityLabel={t('bots.items.view.next', 'Next item')}
              onPress={() => stepper.step(1)}
              disabled={!online || !stepper.canStep(1)}
            />
          </>
        ) : undefined
      }
    />
  )
}
