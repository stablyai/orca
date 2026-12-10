import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useBots } from '@/lib/bot-catalog'
import { isSameBot } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import { createConnectorSetupMount } from '../connector-setup-mount'

const BotTelegramSetupDialog = lazyWithRetry(() =>
  import('./BotTelegramSetupDialog').then((m) => ({ default: m.BotTelegramSetupDialog }))
)

const telegramSetup = createConnectorSetupMount<{ replaceTelegramBotId?: string }>()

/** Opens setup at the app root: Reconnect's link card goes away once the new bot pairs. */
export const openTelegramSetup = (bot: Bot, replaceTelegramBotId?: string): number =>
  telegramSetup.open(bot, replaceTelegramBotId ? { replaceTelegramBotId } : {})

export function TelegramSetupMount(): React.JSX.Element | null {
  const current = telegramSetup.useRequest()
  const liveBot = useBots().find((entry) => current && isSameBot(entry, current.bot))
  if (!current) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <BotTelegramSetupDialog
        key={current.key}
        bot={liveBot ?? current.bot}
        replaceTelegramBotId={current.replaceTelegramBotId}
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
