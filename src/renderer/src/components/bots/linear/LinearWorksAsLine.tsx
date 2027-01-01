import React from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useTranslate } from '@/i18n/use-translate'
import { startConnectorConnect } from '@/lib/bots/connectors/connector-connect-state'
import { useConnectorConnect } from '@/lib/bots/connectors/connector-connect-store'
import { useBotHostPagesOpen } from '@/lib/bots/hosts/bot-host-page'
import type { Bot } from '#shared/bot-types'
import type { ConnectorWorksAs } from '#shared/connectors/connector-works-as'
import { ConnectorWorksAsLine } from '../connectors/ConnectorWorksAsLine'
import { HOW_TO_ASK_ESCAPED } from '../connectors/BotHowToAsk'
import { botLinearErrorMessage } from './bot-linear-copy'
import { useBotComputerLabel } from '../hosts/use-bot-host-label'

export function LinearWorksAsLine({
  bot,
  workspaceId,
  worksAs
}: {
  bot: Pick<Bot, 'id' | 'hostId' | 'name'>
  workspaceId: string
  worksAs: ConnectorWorksAs
}): React.JSX.Element {
  const t = useTranslate()
  const computer = useBotComputerLabel(bot.hostId)
  const owner = `works-as:${bot.id}:${workspaceId}`
  const connect = useConnectorConnect(bot.hostId, 'linear', owner)
  const pagesOpen = useBotHostPagesOpen(bot.hostId)
  const canSignIn =
    !isPairedWebClientWindow() && pagesOpen && (worksAs.kind !== 'bot' || worksAs.canSignIn)
  const action = {
    actionDisabled: connect.status === 'waiting',
    error: connect.status === 'failed' ? botLinearErrorMessage(connect.error, computer) : null,
    onAction: () => void startConnectorConnect(bot.hostId, 'linear', { owner })
  }
  switch (worksAs.kind) {
    case 'account':
      return (
        <ConnectorWorksAsLine
          text={
            computer
              ? t(
                  'bots.linear.worksAs.accountOnHost',
                  'Works as {{name}}, your Linear sign-in on {{host}}.',
                  { name: worksAs.name, host: computer, ...HOW_TO_ASK_ESCAPED }
                )
              : t(
                  'bots.linear.worksAs.account',
                  'Works as {{name}}, your Linear sign-in on this computer.',
                  { name: worksAs.name, ...HOW_TO_ASK_ESCAPED }
                )
          }
        />
      )
    case 'stopped': {
      const values = { name: worksAs.name, bot: bot.name, ...HOW_TO_ASK_ESCAPED }
      return (
        <ConnectorWorksAsLine
          warning
          text={
            canSignIn
              ? t(
                  'bots.linear.worksAs.stoppedConnect',
                  'The sign-in of {{name}} stopped working. {{bot}} does no Linear work until it is connected again. <action>Connect again</action>',
                  values
                )
              : t(
                  'bots.linear.worksAs.stopped',
                  'The sign-in of {{name}} stopped working. {{bot}} does no Linear work until it is connected again.',
                  values
                )
          }
          {...(canSignIn ? action : {})}
        />
      )
    }
    case 'bot': {
      const values = { bot: bot.name, ...HOW_TO_ASK_ESCAPED }
      return (
        <ConnectorWorksAsLine
          text={
            canSignIn
              ? t(
                  'bots.linear.worksAs.botSignIn',
                  'Works as {{bot}} (via Orca). <action>Sign in to Linear</action> to work as yourself.',
                  values
                )
              : t('bots.linear.worksAs.bot', 'Works as {{bot}} (via Orca).', values)
          }
          {...(canSignIn ? action : {})}
        />
      )
    }
  }
}
