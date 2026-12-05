import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useBots } from '@/lib/bot-catalog'
import { isSameBot } from '@/lib/bot-hosts'
import { closeSlackSetup, useSlackSetupRequest } from './slack-setup-request'

const BotSlackSetupDialog = lazyWithRetry(() =>
  import('./BotSlackSetupDialog').then((module) => ({ default: module.BotSlackSetupDialog }))
)

/** Setup survives the switch from Settings or the bot page to the browser tab. */
export function SlackSetupMount(): React.JSX.Element | null {
  const request = useSlackSetupRequest()
  const bots = useBots(request !== null)
  if (!request) {
    return null
  }
  const bot = bots.find((entry) => isSameBot(entry, request.bot)) ?? request.bot
  return (
    <Suspense fallback={null}>
      <BotSlackSetupDialog
        key={request.key}
        bot={bot}
        teamId={request.teamId}
        open
        onOpenChange={(open) => {
          if (!open) {
            closeSlackSetup(request.key)
          }
        }}
      />
    </Suspense>
  )
}
