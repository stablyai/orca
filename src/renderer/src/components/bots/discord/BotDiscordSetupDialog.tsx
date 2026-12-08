// @protected-copy: drawn inside the security-surface setup dialog
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotDiscord, useDiscordAwait } from '@/lib/bot-discord-state'
import { cancelConnectorConnect, useConnectorConnect } from '@/lib/connector-connect-state'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import type { Bot } from '../../../../../shared/bot-types'
import { ConnectorSetupDialog, useSetupStepAside } from '../connector-setup-surface'
import { OrcaCloudSignInGate, orcaCloudSignInReason } from '../orca-cloud-sign-in'
import { BotDiscordSetupFlow, DISCORD } from './BotDiscordSetupFlow'

type Props = { bot: Bot; guildId?: string; open: boolean; onOpenChange: (open: boolean) => void }

export function BotDiscordSetupDialog({ bot, guildId, open, onOpenChange }: Props) {
  const t = useTranslate()
  useConnectorSetupOpen(open)
  const close = () => {
    cancelConnectorConnect(bot.hostId, 'discord')
    onOpenChange(false)
  }
  const title = t('bots.discord.setup.title', 'Add {{name}} to Discord', { name: bot.name })
  const connect = useConnectorConnect(bot.hostId, 'discord')
  const discordAwait = useDiscordAwait(bot.hostId)
  const waiting = connect.status === 'waiting' || discordAwait !== null
  const aside = useSetupStepAside()
  return (
    <ConnectorSetupDialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      aside={aside}
      connector={DISCORD}
      service="Discord"
      botName={bot.name}
      waiting={waiting}
      pillAboveWorkspace
    >
      <OrcaCloudSignInGate
        hostId={bot.hostId}
        title={title}
        reason={orcaCloudSignInReason('discord')}
        onCancel={close}
        resume={() => refreshBotDiscord(bot.hostId)}
      >
        <BotDiscordSetupFlow
          bot={bot}
          guildId={guildId}
          title={title}
          onClose={close}
          aside={aside}
        />
      </OrcaCloudSignInGate>
    </ConnectorSetupDialog>
  )
}
