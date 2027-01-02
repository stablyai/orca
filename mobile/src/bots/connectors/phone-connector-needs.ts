// The bot's connectors that need the owner, as Needs you lists them: the shared list's entries
// (bot-connector-entries) that need the owner, from the reads the Connectors page shares. Each opens
// the connector's own page in Settings › Connectors.
import { useMemo } from 'react'
import { botLinearWorkspaces, botSlackApps } from '#shared/bot-types'
import { botConnectorTitleLine } from '#shared/bots/connectors/bot-connector-titles'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileComposio } from '../../session/native-chat/transcript/bot-cards/mobile-composio-store'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { PhoneBot } from '../core/host-bots-operations'
import { botToolProblemOwnWords, botToolProblemText } from '#shared/bot-tools'
import { botToolSignInFace } from '#shared/bots/tools/bot-tool-sign-in-face'
import { botToolSignInLine } from '../tools/bot-tool-words'
import {
  composioProblemLine,
  phoneConnectorEntries,
  type PhoneConnectorEntry,
  type PhoneConnectorSources
} from './connector-entry-rows'
import type { ConnectorPage } from './connector-pages'
import { usePhoneGoogleStatus } from './phone-google-accounts'
import { useReadsAtMostEveryMinute } from './phone-connector-reads'
import { useSharedBotTools } from '../tools/use-bot-tools-page'
import { usePhoneBotSlack } from './use-phone-bot-slack'
import { usePhoneGitHubAccount, usePhoneLinearAccount } from './use-phone-connector-account'

export type PhoneConnectorNeed = {
  key: string
  /** The connector's row title, e.g. "Slack · Stably". */
  title: string
  /** The service alone, e.g. "Slack", for a list of them. */
  service: string
  /** What is wrong, in the words its own row in Connectors uses. */
  need: string
  page: ConnectorPage
}

/** Where a need is fixed: the connector's page, as the desktop's Open {{name}} opens its row. */
function needPage(entry: PhoneConnectorEntry): ConnectorPage | null {
  switch (entry.kind) {
    case 'slack':
      return { kind: 'slack', teamId: entry.teamId }
    case 'linear':
      return { kind: 'linear', workspaceId: entry.linear.workspaceId }
    case 'github':
      return { kind: 'github', installationId: entry.installation?.installationId ?? null }
    case 'google':
      return { kind: 'google' }
    case 'composio':
      return { kind: 'composio', app: entry.connection.app, label: entry.connection.label }
    case 'composio-problem':
      return entry.problem === 'key' ? { kind: 'composio-key' } : { kind: 'list' }
    case 'app':
      return { kind: 'tool', name: entry.tool.name, signIn: false }
    case 'discord':
    case 'teams':
    case 'telegram':
    case 'imessage':
    case 'lark':
    case 'plugin':
    case 'webhooks':
      return null
  }
}

function connectorNeed(entry: PhoneConnectorEntry, hostName: string, t: Translate): string {
  switch (entry.kind) {
    case 'app': {
      const { tool, problem } = entry
      return tool.keyMissing
        ? t('bots.tools.keyMissing', 'Saved key is missing')
        : (botToolSignInLine(botToolSignInFace(tool, problem, false, undefined), t, hostName) ??
            (botToolProblemOwnWords(problem) ? botToolProblemText(problem, t) : undefined) ??
            t('bots.tools.wontStart', 'Won’t start'))
    }
    case 'composio':
    case 'composio-problem':
      return entry.problem
        ? composioProblemLine(entry.problem, t)
        : t('bots.tools.face.signInAgain', 'Sign in again')
    case 'slack':
    case 'linear':
    case 'discord':
    case 'teams':
    case 'telegram':
    case 'lark':
    case 'plugin':
    case 'github':
    case 'google':
    case 'webhooks':
    case 'imessage':
      return entry.need ?? t('bots.tools.face.needsSignIn', 'Needs sign-in')
  }
}

/** The entries that need the owner; Google only once read, as Connectors lists it before then. */
export function phoneConnectorNeeds(
  sources: PhoneConnectorSources,
  googleRead: boolean,
  t: Translate
): PhoneConnectorNeed[] {
  const separator = t('bots.connector.titleSeparator', ' · ')
  return phoneConnectorEntries(sources).flatMap((entry) => {
    const page = needPage(entry)
    if (!entry.needsOwner || !page || (entry.kind === 'google' && !googleRead)) {
      return []
    }
    return [
      {
        key: entry.key,
        title: botConnectorTitleLine(entry.title, separator),
        service: entry.title.service,
        need: connectorNeed(entry, sources.hostName, t),
        page
      }
    ]
  })
}

/** The needs while `client` is set (the panel shows); the reads only the bot's connectors call for,
 *  and a tool app's sign-in from the last check Connectors ran. */
export function usePhoneConnectorNeeds({
  client,
  bot,
  reads,
  hostKey,
  hostName
}: {
  client: RpcClient | null
  bot: PhoneBot
  reads: number
  hostKey: string
  hostName: string
}): PhoneConnectorNeed[] {
  const t = useMobileTranslation()
  const shown = client !== null
  const again = useReadsAtMostEveryMinute(reads)
  const slack = usePhoneBotSlack(
    client,
    hostKey,
    bot.id,
    again,
    shown && (botSlackApps(bot).length > 0 || bot.slackPending !== undefined)
  )
  const linear = usePhoneLinearAccount(
    client,
    hostKey,
    shown && botLinearWorkspaces(bot).length > 0,
    again
  )
  const github = usePhoneGitHubAccount(client, hostKey, shown && bot.github !== null, again)
  const google = usePhoneGoogleStatus(client, hostKey, shown && bot.google === true, again)
  const composio = useMobileComposio(client, hostKey, bot.id)
  const tools = useSharedBotTools(client, hostKey, bot.id, shown, again)
  return useMemo(
    () =>
      phoneConnectorNeeds(
        {
          bot,
          slack: slack.view,
          linear: linear.view,
          githubState: github.view.status === 'ready' ? github.view.value : null,
          googleEmails: (google.status?.accounts ?? []).map((account) => account.email),
          composio,
          tools,
          hostName,
          t
        },
        google.status !== null,
        t
      ),
    [bot, slack.view, linear.view, github.view, google.status, composio, tools, hostName, t]
  )
}
