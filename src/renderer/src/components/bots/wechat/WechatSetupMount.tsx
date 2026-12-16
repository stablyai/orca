import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useBots } from '@/lib/bot-catalog'
import { isSameBot } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import { createConnectorSetupMount } from '../connector-setup-mount'

const BotWechatSetupDialog = lazyWithRetry(() =>
  import('./BotWechatSetupDialog').then((m) => ({ default: m.BotWechatSetupDialog }))
)

const wechatSetup = createConnectorSetupMount<{
  replaceWechatBotId?: string
}>()

/** Opens setup at the app root: the card's Reconnect/Set-up-again link survives tab switches. */
export const openWechatSetup = (bot: Bot, replaceWechatBotId?: string): number =>
  wechatSetup.open(bot, replaceWechatBotId ? { replaceWechatBotId } : {})

export function WechatSetupMount(): React.JSX.Element | null {
  const current = wechatSetup.useRequest()
  const liveBot = useBots(Boolean(current)).find(
    (entry) => current && isSameBot(entry, current.bot)
  )
  if (!current) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <BotWechatSetupDialog
        key={current.key}
        bot={liveBot ?? current.bot}
        replaceWechatBotId={current.replaceWechatBotId}
        open
        onOpenChange={(open) => {
          if (!open) {
            wechatSetup.close(current.key)
          }
        }}
      />
    </Suspense>
  )
}
