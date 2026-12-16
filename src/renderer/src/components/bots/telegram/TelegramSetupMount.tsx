import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useBots } from '@/lib/bot-catalog'
import { isSameBot } from '@/lib/bot-hosts'
import { telegramSetup } from './telegram-setup-request'

export { openTelegramClaim, openTelegramSetup } from './telegram-setup-request'

const BotTelegramSetupDialog = lazyWithRetry(() =>
  import('./BotTelegramSetupDialog').then((m) => ({ default: m.BotTelegramSetupDialog }))
)

export function TelegramSetupMount(): React.JSX.Element | null {
  const current = telegramSetup.useRequest()
  const liveBot = useBots(Boolean(current)).find(
    (entry) => current && isSameBot(entry, current.bot)
  )
  if (!current) {
    return null
  }
  return (
    <Suspense fallback={null}>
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
  )
}
