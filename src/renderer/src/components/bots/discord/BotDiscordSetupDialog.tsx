// @protected-copy: drawn inside the security-surface setup dialog
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  refreshBotDiscord,
  stopAwaitingDiscord,
  useDiscordAwait,
  type DiscordWait
} from '@/lib/bots/connectors/bot-discord-state'
import {
  cancelConnectorConnect,
  useConnectorConnect
} from '@/lib/bots/connectors/connector-connect-state'
import { useConnectorSetupOpen } from '@/lib/connector-setup-open'
import type { Bot, BotDiscordServer } from '#shared/bot-types'
import { ConnectorSetupDialog, useSetupStepAside } from '../connectors/connector-setup-surface'
import { OrcaCloudSignInGate, orcaCloudSignInReason } from '../connectors/orca-cloud-sign-in'
import { BotDiscordSetupFlow, DISCORD } from './BotDiscordSetupFlow'
import type { DiscordBrowserHandoff } from './DiscordSetupMount'
import { useDiscordInstallBaseline } from './use-discord-install-baseline'

type Props = {
  bot: Bot
  guildId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onBrowserOpen?: DiscordBrowserHandoff
}

export function BotDiscordSetupDialog({ bot, guildId, open, onOpenChange, onBrowserOpen }: Props) {
  const t = useTranslate()
  useConnectorSetupOpen('discord', open)
  // Held above DialogContent so stepping aside (which toggles Dialog modal) keeps the watch, baseline and done state.
  const waitRef = useRef<DiscordWait | null>(null)
  const installBaseline = useDiscordInstallBaseline(bot, waitRef)
  const [doneServer, setDoneServer] = useState<BotDiscordServer | null>(null)
  const stopWait = useCallback(() => {
    if (waitRef.current) {
      stopAwaitingDiscord(bot.hostId, waitRef.current)
      waitRef.current = null
    }
  }, [bot.hostId])
  useEffect(() => {
    if (!open) {
      stopWait()
    }
    return stopWait
  }, [open, stopWait])
  const close = () => {
    stopWait()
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
          waitRef={waitRef}
          installBaseline={installBaseline}
          stopWait={stopWait}
          doneServer={doneServer}
          onDone={setDoneServer}
          onBrowserOpen={onBrowserOpen}
        />
      </OrcaCloudSignInGate>
    </ConnectorSetupDialog>
  )
}
