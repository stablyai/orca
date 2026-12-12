import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useBots } from '@/lib/bot-catalog'
import { isSameBot } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import {
  ConnectorSetupWorkspaceGuard,
  createConnectorSetupMount,
  type SetupBrowserHandoff
} from '../connector-setup-mount'

export type DiscordBrowserHandoff = SetupBrowserHandoff

const BotDiscordSetupDialog = lazyWithRetry(() =>
  import('./BotDiscordSetupDialog').then((m) => ({ default: m.BotDiscordSetupDialog }))
)

const discordSetup = createConnectorSetupMount<{ guildId?: string }>()

export const openDiscordSetup = (bot: Bot, guildId?: string): number =>
  discordSetup.open(bot, { guildId })
export const closeDiscordSetup = discordSetup.close

export function useOwnedDiscordSetup(bot: Bot): (guildId?: string) => void {
  const open = discordSetup.useOwned(bot)
  return (guildId) => open({ guildId })
}

function DiscordSetupDialogHost({
  current
}: {
  current: NonNullable<ReturnType<typeof discordSetup.useRequest>>
}): React.JSX.Element {
  const liveBot = useBots().find((entry) => isSameBot(entry, current.bot)) ?? current.bot
  return (
    <>
      <Suspense fallback={null}>
        <BotDiscordSetupDialog
          key={current.key}
          bot={liveBot}
          guildId={current.guildId}
          open
          onOpenChange={(open) => {
            if (!open) {
              closeDiscordSetup(current.key)
            }
          }}
          onBrowserOpen={(opening, cancel) =>
            discordSetup.transferToBrowserWorkspace(current.key, opening, cancel)
          }
        />
      </Suspense>
      {current.workspace && (
        <ConnectorSetupWorkspaceGuard
          requestKey={current.key}
          workspace={current.workspace}
          onLeave={closeDiscordSetup}
        />
      )}
    </>
  )
}

/** Setup survives the switch from Settings or the bot page to the browser tab. */
export function DiscordSetupMount(): React.JSX.Element | null {
  const current = discordSetup.useRequest()
  return current ? <DiscordSetupDialogHost current={current} /> : null
}
