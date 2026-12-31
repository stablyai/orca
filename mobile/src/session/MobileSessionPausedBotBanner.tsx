import { Pause } from 'lucide-react-native'
import { botUpdate } from '../bots/core/bot-sheet-operations'
import { failToast } from '../components/feedback/fail-toast'
import { HostRouteNoticeBanner } from '../components/host-connection/HostRouteNoticeBanner'
import { Presence } from '../components/motion/AutoHeight'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { MobileSessionGroups } from './mobile-session-groups'

/** Above a paused bot's chat until it is resumed, as on desktop. In the page, as it can stay for days. */
export function MobileSessionPausedBotBanner({
  controller: {
    bot: { routeBot },
    connection: { client },
    feedback
  },
  hidden
}: {
  controller: Pick<MobileSessionGroups, 'bot' | 'connection' | 'feedback'>
  hidden: boolean
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const message = t('bots.pausedBanner', 'Paused. Nothing runs for you until you turn it back on.')
  const resume = async () => {
    try {
      const params = { botId: routeBot!.bot.id, updates: { paused: false } }
      routeBot!.applyBot(botUpdate.interpret(await botUpdate.request(client!, params)).bot)
    } catch {
      failToast(feedback.showToast, t('bots.saveFailed', 'Couldn’t save'))
    }
  }
  return (
    <Presence>
      {routeBot?.bot.paused && client && !hidden ? (
        <HostRouteNoticeBanner
          leading={<Pause size={16} color={colors.textSecondary} />}
          message={message}
          action={{ label: t('bots.webhooks.resume', 'Resume'), onPress: () => void resume() }}
          actionBeside
        />
      ) : null}
    </Presence>
  )
}
