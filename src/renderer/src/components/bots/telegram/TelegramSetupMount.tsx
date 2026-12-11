import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useBots } from '@/lib/bot-catalog'
import { isSameBot } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import type { ConnectorTelegramBotStatus } from '../../../../../shared/connector-bot-telegram-contract'
import { createConnectorSetupMount } from '../connector-setup-mount'
import type { TelegramSetupStep } from './telegram-setup-step'

const BotTelegramSetupDialog = lazyWithRetry(() =>
  import('./BotTelegramSetupDialog').then((m) => ({ default: m.BotTelegramSetupDialog }))
)

const telegramSetup = createConnectorSetupMount<{
  replaceTelegramBotId?: string
  initialStep?: TelegramSetupStep
}>()

/** Opens setup at the app root: Reconnect's link card goes away once the new bot pairs. */
export const openTelegramSetup = (bot: Bot, replaceTelegramBotId?: string): number =>
  telegramSetup.open(bot, replaceTelegramBotId ? { replaceTelegramBotId } : {})

/** Finish setup for a bot connected by token: straight to its pair code. */
export const openTelegramClaim = (
  bot: Bot,
  claim: { bot: ConnectorTelegramBotStatus; code: string }
): number => telegramSetup.open(bot, { initialStep: { kind: 'claim', ...claim, error: null } })

function TelegramSetupDialogHost({
  current
}: {
  current: NonNullable<ReturnType<typeof telegramSetup.useRequest>>
}): React.JSX.Element {
  const liveBot = useBots().find((entry) => isSameBot(entry, current.bot))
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

export function TelegramSetupMount(): React.JSX.Element | null {
  const current = telegramSetup.useRequest()
  if (!current) {
    return null
  }
  return <TelegramSetupDialogHost current={current} />
}
