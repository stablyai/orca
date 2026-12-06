// The old bot, an arrow, then the new bot's picture or the bot an earlier import made. The desktop's ImportBotHero.
import type { ReactNode } from 'react'
import { ArrowRight } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'
import { botInitial } from '../../../src/shared/bots/bot-avatar-fallback'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import type { ListedBot } from './host-bots-operations'
import { BOT_HERO_FACE, MobileBotAvatar } from './MobileBotAvatar'

export function MobileBotImportHero(props: {
  oldName: string | null | undefined
  oldLabel: string
  picture: ReactNode
  existing: ListedBot | null
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const { existing } = props
  return (
    <View className="flex-row items-center justify-center gap-4 pt-2">
      <View className="max-w-30 items-center gap-1">
        {props.oldName ? (
          <MobileBotAvatar
            avatar={{ kind: 'text', text: botInitial(props.oldName) }}
            size={BOT_HERO_FACE}
          />
        ) : (
          <View className="size-14 items-center justify-center rounded-lg border border-dashed border-separator">
            <Text variant="display" tone="muted">
              ?
            </Text>
          </View>
        )}
        <Text variant="caption" tone="muted" numberOfLines={1}>
          {props.oldLabel}
        </Text>
      </View>
      <Icon icon={ArrowRight} size={20} color={colors.mutedForeground} />
      <View className="max-w-30 items-center gap-1">
        {existing ? (
          <MobileBotAvatar avatar={mobileBotAvatarSource(existing)} size={BOT_HERO_FACE} />
        ) : (
          props.picture
        )}
        <Text variant="caption" tone="muted" numberOfLines={1}>
          {existing ? existing.name : t('bots.import.newBot', 'New bot')}
        </Text>
      </View>
    </View>
  )
}
