import { useRef } from 'react'
import { ListRow } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { SettingsFeature } from '../settings/MobileBotSettingsRoot'
import type { RouteBot } from '../panel/use-route-bot'
import { useAddBotToHomeScreen } from './use-add-bot-to-home-screen'

export function useBotHomeScreenSettings(
  props: { routeBot: RouteBot; showToast: (message: string, durationMs?: number) => void },
  disabled: boolean
): SettingsFeature {
  const t = useMobileTranslation()
  const { bot, hostKey } = props.routeBot
  const add = useAddBotToHomeScreen(hostKey)
  const adding = useRef(false)
  if (!add) {
    return { rows: [], page: null }
  }
  const onPress = () => {
    if (adding.current) {
      return
    }
    adding.current = true
    void add(bot.id)
      .catch(() =>
        props.showToast(
          t('bots.settings.addToHomeScreenFailed', 'Couldn’t add to Home Screen. Try again.'),
          1800
        )
      )
      .finally(() => {
        adding.current = false
      })
  }
  return {
    rows: [
      {
        key: 'home-screen',
        group: 'identity',
        node: (
          <ListRow
            title={t('bots.settings.addToHomeScreen', 'Add to Home Screen')}
            disabled={disabled}
            onPress={onPress}
            accessibilityRole="button"
          />
        )
      }
    ],
    page: null
  }
}
