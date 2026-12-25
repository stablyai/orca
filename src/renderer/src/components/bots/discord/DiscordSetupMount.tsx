import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { isSameBot } from '@/lib/bot-hosts'
import { ConnectorSetupLoadingDialog } from '../connectors/ConnectorSetupLoadingDialog'
import { ConnectorSetupWorkspaceGuard } from '../connectors/connector-setup-mount'
import { closeDiscordSetup, discordSetup, useDiscordSetupRequest } from './discord-setup-request'

export {
  closeDiscordSetup,
  openDiscordSetup,
  useOwnedDiscordSetup,
  type DiscordBrowserHandoff
} from './discord-setup-request'

const BotDiscordSetupDialog = lazyWithRetry(() =>
  import('./BotDiscordSetupDialog').then((m) => ({ default: m.BotDiscordSetupDialog }))
)

function DiscordSetupDialogHost({
  current
}: {
  current: NonNullable<ReturnType<typeof discordSetup.useRequest>>
}): React.JSX.Element {
  const t = useTranslate()
  const liveBot = useBots().find((entry) => isSameBot(entry, current.bot)) ?? current.bot
  return (
    <>
      <Suspense
        fallback={
          <ConnectorSetupLoadingDialog
            title={t('bots.discord.setupTitle', 'Set up Discord')}
            onCancel={() => closeDiscordSetup(current.key)}
          />
        }
      >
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
  const current = useDiscordSetupRequest()
  return current ? <DiscordSetupDialogHost current={current} /> : null
}
