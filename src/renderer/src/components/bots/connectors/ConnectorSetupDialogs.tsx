import React, { Suspense, useRef, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { botTarget } from '@/lib/bot-hosts'
import { toast } from 'sonner'
import { readBotGitHub } from '@/lib/bots/connectors/bot-github-state'
import { addGitHubAccess, openGitHubInstall } from '@/lib/bots/connectors/bot-github-install-record'
import { setPendingGitHubAccess } from '@/lib/bots/connectors/bot-github-pending-access'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import type { BotConnectorId } from './AddConnectorDialog'
import { openGitHubInstallPage } from '../github/github-install-page'
import { refreshGoogle } from '../google/google-connect-client'
import { startImportedGoogleSetupInChat } from '../google/setup-cards/google-setup-run-store'
import { botErrorMessage } from '../core/bot-presentation'
import { LarkIcon } from '@/components/icons/LarkIcon'
import { useTranslate } from '@/i18n/use-translate'
import { OwnerConnectsGate } from './OwnerConnectsGate'
import { handOffConnectorSetup } from './connector-setup-handoff'
import { useOwnedDiscordSetup } from '../discord/DiscordSetupMount'
import { useOwnedSlackSetup } from '../slack/slack-setup-request'
import { openTeamsSetup } from '../teams/teams-setup-request'
import { openTelegramSetup } from '../telegram/TelegramSetupMount'
import type { ConnectorBrowser } from '@/lib/bots/connectors/connector-page-browser-policy'
import type { Bot } from '#shared/bot-types'
import { googleBotConnectState } from '#shared/google/google-bot-connect-state'

const IMessageSetupDialog = lazy(() => import('../imessage/IMessageSetupDialog'))
const BotLinearSetupDialog = lazy(() =>
  import('../linear/BotLinearSetupDialog').then((module) => ({
    default: module.BotLinearSetupDialog
  }))
)
const BotLarkSetupDialog = lazy(() =>
  import('../lark/BotLarkSetupDialog').then((module) => ({
    default: module.BotLarkSetupDialog
  }))
)
const GoogleAccountsDialog = lazy(() =>
  import('../google/GoogleAccountsChoice').then((module) => ({
    default: module.GoogleAccountsDialog
  }))
)
const GoogleHostChoiceDialog = lazy(() =>
  import('../google/GoogleHostChoiceDialog').then((module) => ({
    default: module.GoogleHostChoiceDialog
  }))
)

/** What a start asks for: the org or workspace, and the browser GitHub's page opens in. */
export type ConnectorSetupOptions = { workspace?: string; destination?: ConnectorBrowser }

/** Each account connector's own setup, as Add connector opens it; `start` opens one. */
export function useConnectorSetup(bot: Bot): {
  start: (connector: BotConnectorId, options?: ConnectorSetupOptions) => void
  dialogs: React.JSX.Element
} {
  const t = useTranslate()
  const [setupOpen, setSetupOpen] = useState<BotConnectorId | 'google-accounts' | null>(null)
  const openSlackSetup = useOwnedSlackSetup(bot)
  const openDiscordSetup = useOwnedDiscordSetup(bot)
  // Only the latest click's read acts, so an extra click can't reopen the dialog after Continue.
  const googleRead = useRef(0)
  const start = (connector: BotConnectorId, options: ConnectorSetupOptions = {}): void => {
    if (handOffConnectorSetup(bot, connector)) {
      return
    }
    if (connector === 'google') {
      const read = ++googleRead.current
      void refreshGoogle(botTarget(bot)).then((view) => {
        if (read !== googleRead.current) {
          return
        }
        const host =
          view.status === 'ready'
            ? googleBotConnectState({
                allowed: bot.google === true,
                client: view.google.client,
                accounts: view.google.accounts
              }).host
            : 'no-app'
        if (host === 'connected') {
          setSetupOpen('google-accounts')
        } else if (host === 'no-app') {
          setSetupOpen('google')
        } else {
          // The app is here: only the owner's sign-in is left, on the setup's own sign-in card.
          void startImportedGoogleSetupInChat(bot).catch((error: unknown) =>
            toast.error(botErrorMessage(error))
          )
        }
      })
      return
    }
    // Another org: a GitHub sign-in reads what the login picked reaches, and GitHub's install page
    // opens only for an org it can't. A paired web client can't start a sign-in: the page alone.
    const addAccess = (installUrl: string): void => {
      const installPage = () => void openGitHubInstallPage(bot, installUrl, options.destination)
      if (isPairedWebClientWindow()) {
        installPage()
      } else {
        addGitHubAccess(bot, options.workspace, installPage, options.destination)
      }
    }
    if (connector === 'github') {
      const view = readBotGitHub(bot.hostId)
      if (bot.github && view.status === 'ready') {
        addAccess(view.github.installUrl)
      } else {
        // Its own always-mounted dialog: minimized to the pill, it outlives this bot's page.
        openGitHubInstall(bot)
        if (bot.github && options.destination) {
          setPendingGitHubAccess(addAccess)
        }
      }
      return
    }
    if (connector === 'slack') {
      openSlackSetup()
      return
    }
    if (connector === 'discord') {
      openDiscordSetup()
      return
    }
    if (connector === 'teams') {
      openTeamsSetup(bot)
      return
    }
    if (connector === 'telegram') {
      openTelegramSetup(bot)
      return
    }
    setSetupOpen(connector)
  }
  const dialogs = (
    <Suspense fallback={null}>
      {setupOpen === 'imessage' && (
        <IMessageSetupDialog key={bot.hostId + bot.id} bot={bot} close={() => setSetupOpen(null)} />
      )}
      {setupOpen === 'linear' ? (
        <BotLinearSetupDialog
          bot={bot}
          open
          onOpenChange={(next) => setSetupOpen(next ? 'linear' : null)}
        />
      ) : null}
      {setupOpen === 'lark' ? (
        <OwnerConnectsGate
          bot={bot}
          connector={{ id: 'lark', Icon: LarkIcon }}
          service={t('bots.lark.service.combined', 'Feishu / Lark')}
          onClose={() => setSetupOpen(null)}
        >
          <BotLarkSetupDialog
            bot={bot}
            open
            onOpenChange={(next) => setSetupOpen(next ? 'lark' : null)}
          />
        </OwnerConnectsGate>
      ) : null}
      {setupOpen === 'google-accounts' ? (
        <GoogleAccountsDialog
          bot={bot}
          open
          onOpenChange={(next) => setSetupOpen(next ? 'google-accounts' : null)}
        />
      ) : null}
      {setupOpen === 'google' ? (
        <GoogleHostChoiceDialog
          bot={bot}
          open
          onOpenChange={(next) => setSetupOpen(next ? 'google' : null)}
        />
      ) : null}
    </Suspense>
  )
  return { start, dialogs }
}
