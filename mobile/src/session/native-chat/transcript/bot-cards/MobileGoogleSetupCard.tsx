// A Google setup card in a bot's chat on the phone, drawn from the bot's setup run, so it
// follows the run as the bot, the computer or this phone moves it.
import { Globe } from 'lucide-react-native'
import { botGoogleAccess } from '#shared/google/google-bot-accounts'
import type { GoogleSetupCardRef } from '#shared/google/google-setup-card'
import { useHostBotById } from '../../../../bots/core/host-bot-store'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileBotCardFallback } from './MobileBotCardFallback'
import { useMobileBotCardHost } from './mobile-bot-card-host'
import { useMobileGoogleSetup } from './mobile-google-setup-store'
import { MobileGoogleSetupRunCard } from './MobileGoogleSetupRunCard'
import { GOOGLE_LINE_MARK } from './MobileGoogleSetupCardParts'
import { MobileNativeChatSettledLine } from '../kit/MobileNativeChatSettledLine'

export function MobileGoogleSetupCard({
  card,
  fallback,
  fontScale
}: {
  card: GoogleSetupCardRef
  /** The host's line, for a bot or run this phone can't read. */
  fallback: string
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const host = useMobileBotCardHost()
  const bot = useHostBotById(card.botId)
  // Only for a bot this phone lists: the host refuses a read for any other.
  const setup = useMobileGoogleSetup(
    bot ? (host?.client ?? null) : null,
    host?.hostKey ?? null,
    card.botId,
    card.runId
  )
  const run = setup?.run
  if (!host || !bot || !run) {
    return (
      <MobileBotCardFallback
        icon={Globe}
        title={t('chat.botCards.google.fallbackTitle', 'Google setup')}
        meta={t('chat.botCards.finishOnComputer', 'Finish it in Orca on your computer')}
        fallback={fallback}
        fontScale={fontScale}
      />
    )
  }
  if (run.id !== card.runId) {
    return (
      <MobileNativeChatSettledLine
        icon={GOOGLE_LINE_MARK}
        label={t('chat.botCards.google.endedCapsule', 'Google setup ended')}
        fontScale={fontScale}
      />
    )
  }
  return (
    <MobileGoogleSetupRunCard
      card={card}
      scope={{
        client: host.client,
        hostKey: host.hostKey,
        botId: bot.id,
        botName: bot.name,
        access: botGoogleAccess(bot),
        run,
        blocker: setup.blocker,
        fontScale
      }}
    />
  )
}
