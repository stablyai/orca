import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { isSameBot } from '@/lib/bot-hosts'
import { TelegramIcon } from '@/components/icons/TelegramIcon'
import { OwnerConnectsGate } from '../connectors/OwnerConnectsGate'
import { ConnectorSetupLoadingDialog } from '../connectors/ConnectorSetupLoadingDialog'
import { telegramSetup, useTelegramSetupRequest } from './telegram-setup-request'

export { openTelegramClaim, openTelegramSetup } from './telegram-setup-request'

const BotTelegramSetupDialog = lazyWithRetry(() =>
  import('./BotTelegramSetupDialog').then((m) => ({ default: m.BotTelegramSetupDialog }))
)

export function TelegramSetupMount(): React.JSX.Element | null {
  const t = useTranslate()
  const current = useTelegramSetupRequest()
  const liveBot = useBots(Boolean(current)).find(
    (entry) => current && isSameBot(entry, current.bot)
  )
  if (!current) {
    return null
  }
  return (
    <OwnerConnectsGate
      bot={current.bot}
      connector={{ id: 'telegram', Icon: TelegramIcon }}
      service={t('bots.telegram.serviceName', 'Telegram')}
      onClose={() => telegramSetup.close(current.key)}
    >
      <Suspense
        fallback={
          <ConnectorSetupLoadingDialog
            title={t('bots.telegram.setupTitle', 'Set up Telegram')}
            onCancel={() => telegramSetup.close(current.key)}
          />
        }
      >
        <BotTelegramSetupDialog
          key={current.key}
          bot={liveBot ?? current.bot}
          replaceTelegramBotId={current.replaceTelegramBotId}
          {...(current.initialStep ? { initialStep: current.initialStep } : {})}
          open
          onOpenChange={(open) => {
            if (!open) {
              telegramSetup.close(current.key)
            }
          }}
        />
      </Suspense>
    </OwnerConnectsGate>
  )
}
