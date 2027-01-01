// @protected-copy: says which account is taken off a bot.
// An account given to one bot: how its GitHub page connects it, takes it off and says that it stopped.
import React, { useState } from 'react'
import { Unplug, UserRoundPlus } from 'lucide-react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { botGitHubConnectCalls } from '@/lib/bot-connector-host-calls'
import { type BotGitHubView, refreshBotGitHub } from '@/lib/bots/connectors/bot-github-state'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import type { Bot } from '#shared/bot-types'
import { gitHubOwnAccount } from '#shared/connector-bot-github-contract'
import type { GitHubWorksAs } from '#shared/connectors/connector-works-as'
import type { BotConnectorActions, BotConnectorStatus } from '../connectors/bot-connector-row-parts'
import { botErrorMessage } from '../core/bot-presentation'
import { ghSignedOutStatus } from './GhSignedOutLine'
import { GitHubConnectAccountDialog } from './GitHubConnectAccountDialog'

/** What the list says where the bot can't work on GitHub; `ghHost`: where gh is signed out. */
export function gitHubRowWarning(
  ghHost: string | null,
  worksAs: GitHubWorksAs | undefined
): BotConnectorStatus | null {
  const label = ghHost
    ? ghSignedOutStatus(ghHost)
    : worksAs?.kind === 'stopped'
      ? translate('bots.github.worksAs.stoppedStatus', 'Sign-in stopped working')
      : null
  return label === null ? null : { label, tone: 'warning', listOnly: true }
}

export function useGitHubOwnAccount(
  bot: Bot,
  view: BotGitHubView
): {
  isConnected: boolean
  menu: BotConnectorActions['extra']
  /** None where this person can't. */
  connect: (() => void) | undefined
  dialog: React.JSX.Element
} {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [connecting, setConnecting] = useState(false)
  const { isConnected, login, mayConnect } = gitHubOwnAccount(
    view.status === 'ready' ? view.github : null,
    bot.id,
    Boolean(bot.shareViewer)
  )
  const connect = mayConnect ? () => setConnecting(true) : undefined

  const disconnect = async (login: string): Promise<void> => {
    const confirmed = await confirm({
      title: t('bots.github.connectAccount.disconnectTitle', 'Disconnect @{{login}}?', { login }),
      description: t(
        'bots.github.connectAccount.disconnectNote',
        '{{bot}} no longer works on GitHub as @{{login}}.',
        { bot: bot.name, login }
      ),
      confirmLabel: t('bots.github.connectAccount.disconnect', 'Disconnect'),
      confirmVariant: 'destructive',
      ignoresOpeningGesture: 'buttons'
    })
    if (!confirmed) {
      return
    }
    await botGitHubConnectCalls(bot.hostId, bot.id)
      .disconnect(login)
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
    await refreshBotGitHub(bot.hostId)
  }

  const menu =
    login !== null
      ? [
          {
            key: 'disconnect-account',
            label: t('bots.github.connectAccount.disconnectMenu', 'Disconnect @{{login}}…', {
              login
            }),
            icon: <Unplug />,
            onClick: () => void disconnect(login)
          }
        ]
      : connect
        ? [
            {
              key: 'connect-account',
              label: t('bots.github.connectAccount.menu', 'Work as another account…'),
              icon: <UserRoundPlus />,
              onClick: connect
            }
          ]
        : null
  return {
    isConnected,
    menu,
    connect,
    dialog: <GitHubConnectAccountDialog bot={bot} open={connecting} onOpenChange={setConnecting} />
  }
}
