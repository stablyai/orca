// The Items all-clear line, as the desktop's BotItemsAllClear: "Nothing needs you" with a check, muted,
// at a row's height so it reads as a state rather than a section header. The page header already shows
// the bot, so the line carries no picture.
import { CircleCheck } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import type { PhoneBot } from '../host-bots-operations'

export function MobileBotItemsAllClear() {
  const colors = useUiColors()
  const t = useMobileTranslation()
  return (
    <View className="min-h-11 flex-row items-center gap-3 px-4">
      <Icon icon={CircleCheck} size={20} color={colors.mutedForeground} />
      <Text tone="muted">{t('bots.items.empty.allClear', 'Nothing needs you')}</Text>
    </View>
  )
}

/** A group's: none while every member is paused, as on the desktop. */
export function MobileBotGroupItemsAllClear({ members }: { members: readonly PhoneBot[] }) {
  return members.every((bot) => bot.paused) ? null : <MobileBotItemsAllClear />
}
