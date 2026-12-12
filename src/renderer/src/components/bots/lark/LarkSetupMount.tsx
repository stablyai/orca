import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useBots } from '@/lib/bot-catalog'
import { isSameBot } from '@/lib/bot-hosts'
import type { Bot, BotLarkApp } from '../../../../../shared/bot-types'
import { createConnectorSetupMount } from '../connector-setup-mount'

const BotLarkSetupDialog = lazyWithRetry(() =>
  import('./BotLarkSetupDialog').then((m) => ({ default: m.BotLarkSetupDialog }))
)

export type LarkReplaceApp = Pick<BotLarkApp, 'appId' | 'region'>

const larkSetup = createConnectorSetupMount<{
  replaceApp?: LarkReplaceApp
}>()

/** Opens Lark setup at the app root so credential replacement survives card unmount when appId changes. */
export const openLarkSetup = (bot: Bot): number => larkSetup.open(bot, {})

/** Opens manual credential entry for a failed Lark app without removing it first. */
export const openLarkUpdateCredentials = (bot: Bot, app: LarkReplaceApp): number =>
  larkSetup.open(bot, { replaceApp: { appId: app.appId, region: app.region } })

export function LarkSetupMount(): React.JSX.Element | null {
  const current = larkSetup.useRequest()
  const liveBot = useBots(Boolean(current)).find(
    (entry) => current && isSameBot(entry, current.bot)
  )
  if (!current) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <BotLarkSetupDialog
        key={current.key}
        bot={liveBot ?? current.bot}
        replaceApp={current.replaceApp}
        open
        onOpenChange={(open) => {
          if (!open) {
            larkSetup.close(current.key)
          }
        }}
      />
    </Suspense>
  )
}
