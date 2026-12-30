// Connectors' rows: the shared list's entries (the desktop's BotConnectorsSection rows), each with the
// status the owner acts on, as the phone's reads give it.
import { BOT_CONNECTOR_NAMES } from '../../../../src/shared/bots/create/bot-templates'
import { Fragment, type ReactNode } from 'react'
import { Blocks } from 'lucide-react-native'
import {
  botDiscordServers,
  botLarkApps,
  botLarkServiceName,
  botLinearWorkspaces,
  botMembersFrom,
  botSlackApps,
  botPluginAccounts,
  botTeamsCompanies,
  botTelegramBots
} from '../../../../src/shared/bot-types'
import {
  botConnectorEntries,
  botToolAppSignsIn,
  type BotConnectorEntry
} from '../../../../src/shared/bots/connectors/bot-connector-entries'
import { CONNECTOR_SOURCE_NAMES } from '../../../../src/shared/connectors/external-conversation-link'
import type { BotAccessConnector } from '../../../../src/shared/bots/access/bot-access-reach'
import { botConnectorTitleLine } from '../../../../src/shared/bots/connectors/bot-connector-titles'
import type { BotToolProblem } from '../../../../src/shared/bot-tools'
import type { PhoneOwnTool } from '../tools/bot-tool-operations'
import type { IMessageCard } from '../../../../src/shared/connector-imessage-contract'
import type { ConnectorGitHubState } from '../../../../src/shared/connector-bot-github-contract'
import type { BotUpdateParams } from '../../../../src/shared/rpc-contract/bots-params'
import { ListRow } from '../../components/list/ListGroup'
import type { Translate } from '../../i18n/mobile-i18n'
import type { MobilePalette } from '../../theme/mobile-theme'
import type { MobileComposio } from '../../session/native-chat/transcript/bot-cards/mobile-composio-store'
import type { PhoneBot } from '../core/host-bots-operations'
import { MobileBotTextButton } from '../core/MobileBotTextButton'
import { MobileConnectorLogo } from './MobileConnectorSourceIcon'
import { ToolRow } from '../tools/MobileBotToolsPage'
import type { ConnectorPage } from './connector-pages'
import type { TeammateConnection } from './use-teammate-connection'
import { slackRowFace } from './mobile-slack-copy'
import type { PhoneSlackView } from './use-phone-bot-slack'
import type { PhoneLinearView } from './use-phone-connector-account'
import { botMcpAppLine } from '../../../../src/shared/bots/connectors/bot-app-lines'
import { AppLogoMark } from './MobileBotAddConnector'

const ICON = 20

type PhoneSignIn = NonNullable<MobileComposio['connections']>['connections'][number]

export type PhoneConnectorEntry = BotConnectorEntry<PhoneSignIn, PhoneOwnTool>

/** The services the bot's own record says it has, for the Settings row. */
export function connectorNames(bot: PhoneBot, hasHooks: boolean, t: Translate): string[] {
  // A new connector fails the type check here until it is named.
  const names: Record<BotAccessConnector, string[]> = {
    slack:
      botSlackApps(bot).length > 0 || botMembersFrom(bot.members, 'slack').length > 0
        ? [BOT_CONNECTOR_NAMES.slack]
        : [],
    linear: botLinearWorkspaces(bot).map(() => BOT_CONNECTOR_NAMES.linear),
    discord: botDiscordServers(bot).map(() => CONNECTOR_SOURCE_NAMES.discord),
    teams: botTeamsCompanies(bot).map(() => CONNECTOR_SOURCE_NAMES.teams),
    telegram: botTelegramBots(bot).map(() => CONNECTOR_SOURCE_NAMES.telegram),
    lark: botLarkApps(bot).map(botLarkServiceName),
    plugin: botPluginAccounts(bot).map(({ appName }) => appName),
    github: bot.github ? [BOT_CONNECTOR_NAMES.github] : []
  }
  return [
    ...new Set(Object.values(names).flat()),
    ...(bot.google === true ? [BOT_CONNECTOR_NAMES.google] : []),
    ...(hasHooks ? [t('bots.webhooks.name', 'Webhooks')] : [])
  ]
}

/** The orgs the bot answers in: installed where the host is linked, less the ones removed from it. */
export function githubOrgsOf(
  bot: PhoneBot,
  state: ConnectorGitHubState | null
): ConnectorGitHubState['installations'] {
  return (state?.account ? state.installations : []).filter(
    (entry) => !(bot.github?.removedInstallationIds ?? []).includes(entry.installationId)
  )
}

export type ConnectorRowsInput = {
  bot: PhoneBot
  slack: PhoneSlackView
  linear: PhoneLinearView
  githubState: ConnectorGitHubState | null
  /** The emails of the host's Google accounts read so far. */
  googleEmails: readonly string[]
  /** iMessage's card when it answers for this bot; Needs you leaves it out. */
  iMessage?: IMessageCard | null
  composio: MobileComposio
  /** The bot's tools and their check; null until read. */
  tools: { own: readonly PhoneOwnTool[]; problems: Record<string, BotToolProblem> | null } | null
  webhooksRow: ReactNode
  rereadComposio: () => void
  hostName: string
  /** The host said that its Orca account doesn't have Microsoft Teams. */
  teamsOff: boolean
  online: boolean
  setPage: (page: ConnectorPage) => void
  /** Settings' save, which Add back uses; null while it can't save. */
  save: ((updates: BotUpdateParams['updates']) => unknown) | null
  setConnection: TeammateConnection | null
  t: Translate
  colors: MobilePalette
}

/** The reads the shared list is made from. */
export type PhoneConnectorSources = Pick<
  ConnectorRowsInput,
  | 'bot'
  | 'slack'
  | 'linear'
  | 'githubState'
  | 'googleEmails'
  | 'composio'
  | 'iMessage'
  | 'tools'
  | 'hostName'
  | 't'
>

/** The shared list from the phone's reads; Connectors draws it, Needs you lists what needs the owner. */
export function phoneConnectorEntries(input: PhoneConnectorSources): PhoneConnectorEntry[] {
  const { bot, t } = input
  const linear = input.linear.status === 'ready' ? input.linear.value : null
  return botConnectorEntries(bot, {
    slack: (teamId) => {
      const face = slackRowFace(input.slack, teamId, input.hostName, t)
      return {
        workspace: face.workspace,
        needsOwner: face.next !== null && face.next !== 'retry',
        updateNeeded: face.next === 'update'
      }
    },
    linearNeedsOwner: (workspace) => linearStatus(linear, workspace.workspaceId, t) !== undefined,
    github: {
      installations: input.githubState?.account ? input.githubState.installations : [],
      needsOwner: githubStatus(input.githubState, [], t) !== undefined
    },
    // Listed before Google is read, as the phone always has: its page says what's wrong.
    google: { emails: input.googleEmails },
    composio: {
      key: input.composio.status?.key,
      added: input.composio.status?.added === true,
      unread: input.composio.unread,
      connections: input.composio.connections?.connections ?? []
    },
    imessage: input.iMessage,
    tools: input.tools ? { own: input.tools.own, problems: input.tools.problems ?? {} } : null,
    words: {
      webhooks: t('bots.webhooks.name', 'Webhooks'),
      viaComposio: t('bots.composio.viaComposio', 'via Composio'),
      composioApps: t('bots.composio.toolName', 'Composio apps'),
      titleSeparator: t('bots.connector.titleSeparator', ' · ')
    }
  })
}

function linearStatus(
  state: Extract<PhoneLinearView, { status: 'ready' }>['value'] | null,
  workspaceId: string,
  t: Translate
): string | undefined {
  const linked = state?.workspaces.find((entry) => entry.workspaceId === workspaceId)
  return !state
    ? undefined
    : !linked
      ? t('settings.bots.linearStatus.unlinked', 'Not linked')
      : linked.installed
        ? undefined
        : t('settings.bots.linearStatus.notInstalled', 'Orca not installed')
}

function githubStatus(
  state: ConnectorGitHubState | null,
  orgs: ConnectorGitHubState['installations'],
  t: Translate
): string | undefined {
  return !state || orgs.length > 0
    ? undefined
    : state.account
      ? t('settings.bots.githubStatus.notInstalled', 'Orca not installed')
      : t('settings.bots.githubStatus.unlinked', 'Not linked')
}

/** Every row of the Connectors list, in the shared list's order. */
export function connectorRows(input: ConnectorRowsInput): ReactNode[] {
  const { bot, setPage, t, colors } = input
  const linear = input.linear.status === 'ready' ? input.linear.value : null
  const githubOrgs = githubOrgsOf(bot, input.githubState)
  const separator = t('bots.connector.titleSeparator', ' · ')
  const mark = (source: 'slack' | 'linear' | 'github') => (
    <MobileConnectorLogo source={source} size={ICON} />
  )
  const composioFix = (problem: 'key' | 'unread') => {
    const fix =
      problem === 'key'
        ? {
            label: t('bots.composio.fixKey', 'Fix key'),
            onPress: () => setPage({ kind: 'composio-key' })
          }
        : { label: t('bots.composio.checkAgain', 'Check again'), onPress: input.rereadComposio }
    return {
      onPress: fix.onPress,
      button: (
        <MobileBotTextButton label={fix.label} disabled={!input.online} onPress={fix.onPress} />
      )
    }
  }
  const manageOn = t('bots.connectors.manageOn', 'Manage on {{host}}', { host: input.hostName })
  const rows: ReactNode[] = []
  for (const entry of phoneConnectorEntries(input)) {
    const title = botConnectorTitleLine(entry.title, separator)
    switch (entry.kind) {
      case 'slack': {
        const face = entry.teamId
          ? slackRowFace(input.slack, entry.teamId, input.hostName, t)
          : null
        rows.push(
          <ListRow
            key={entry.key}
            leading={mark('slack')}
            title={title}
            subtitle={face?.description}
            subtitleLines={1}
            // An unfinished setup's description says it already.
            value={face?.next === 'finish' ? undefined : face?.status?.label}
            navigates
            onPress={() => setPage({ kind: 'slack', teamId: entry.teamId })}
          />
        )
        break
      }
      case 'linear': {
        const { workspaceId, urlKey } = entry.linear
        rows.push(
          <ListRow
            key={entry.key}
            leading={mark('linear')}
            title={title}
            subtitle={
              urlKey ? t('bots.linear.address', 'linear.app/{{urlKey}}', { urlKey }) : undefined
            }
            subtitleLines={1}
            value={linearStatus(linear, workspaceId, t)}
            navigates
            onPress={() => setPage({ kind: 'linear', workspaceId })}
          />
        )
        break
      }
      case 'github': {
        const org = entry.installation
        rows.push(
          <ListRow
            key={entry.key}
            leading={mark('github')}
            title={title}
            subtitle={
              org
                ? (org.repositories?.map((repository) => repository.fullName).join(', ') ??
                  t('bots.github.allRepositoriesShort', 'All repositories'))
                : undefined
            }
            subtitleLines={1}
            value={githubStatus(input.githubState, githubOrgs, t)}
            navigates
            onPress={() => setPage({ kind: 'github', installationId: org?.installationId ?? null })}
          />
        )
        // Orgs taken off the bot that still have Orca installed (RemovedGitHubOrgs), after its last org.
        if (!org || org.installationId === githubOrgs.at(-1)?.installationId) {
          rows.push(...removedGitHubRows(input))
        }
        break
      }
      case 'google':
        rows.push(
          <ListRow
            key={entry.key}
            leading={<MobileConnectorLogo source="google" size={ICON} />}
            title={title}
            subtitle={input.googleEmails.length > 0 ? input.googleEmails.join(', ') : undefined}
            subtitleLines={1}
            navigates
            onPress={() => setPage({ kind: 'google' })}
          />
        )
        break
      case 'webhooks':
        if (input.webhooksRow) {
          rows.push(<Fragment key={entry.key}>{input.webhooksRow}</Fragment>)
        }
        break
      case 'discord':
      case 'telegram':
      case 'lark':
      case 'plugin':
      case 'teams':
        rows.push(
          <ListRow
            key={entry.key}
            leading={<MobileConnectorLogo source={entry.kind} size={ICON} />}
            title={title}
            subtitle={manageOn}
            subtitleLines={1}
            {...(entry.kind === 'teams' && input.teamsOff
              ? {}
              : {
                  navigates: true,
                  onPress: () => setPage({ kind: 'people', key: entry.key })
                })}
          />
        )
        break
      case 'imessage':
        // No page of its own: only the owner asks in iMessage.
        rows.push(
          <ListRow
            key={entry.key}
            leading={<MobileConnectorLogo source={entry.kind} size={ICON} />}
            title={title}
            subtitle={manageOn}
            subtitleLines={1}
          />
        )
        break
      case 'composio': {
        const { connection, problem } = entry
        const via = t('bots.composio.viaComposio', 'via Composio')
        rows.push(
          <ListRow
            key={entry.key}
            leading={<AppLogoMark slug={connection.app} />}
            title={title}
            subtitle={
              problem
                ? `${composioProblemLine(problem, t)}${separator}${via}`
                : connection.status === 'active'
                  ? connection.label
                    ? `${connection.label}${separator}${via}`
                    : t('bots.composio.viaComposioLine', 'Via Composio')
                  : t('bots.composio.signedOut', 'Signed out · {{via}}', { via })
            }
            subtitleColor={problem ? colors.agentQuestion : undefined}
            subtitleLines={1}
            // As the desktop's row: a Composio problem's one fix sits on every app it pauses.
            accessory={problem ? composioFix(problem).button : undefined}
            navigates={!problem}
            onPress={() =>
              setPage({ kind: 'composio', app: connection.app, label: connection.label })
            }
          />
        )
        break
      }
      case 'composio-problem': {
        const { problem } = entry
        const fix = composioFix(problem)
        rows.push(
          <ListRow
            key={entry.key}
            leading={<Blocks size={ICON} color={colors.textSecondary} />}
            title={title}
            subtitle={composioProblemLine(problem, t)}
            subtitleColor={colors.agentQuestion}
            subtitleLines={1}
            onPress={fix.onPress}
            accessory={fix.button}
          />
        )
        break
      }
      case 'app':
        rows.push(
          <ToolRow
            key={entry.key}
            title={title}
            // As the desktop's: a browser sign-in app reads as signed in once checked, unless its
            // saved values mean nothing signs in.
            line={
              entry.app?.signIn === 'browser' &&
              botToolAppSignsIn(entry) &&
              !entry.problem &&
              input.tools?.problems != null
                ? t('bots.tools.face.signedIn', 'Signed in')
                : entry.app
                  ? botMcpAppLine(entry.app, t)
                  : undefined
            }
            leading={entry.app ? <AppLogoMark slug={entry.app.id} /> : undefined}
            tool={entry.tool}
            problem={entry.problem}
            hostName={input.hostName}
            disabled={!input.online}
            onOpen={(signIn) => setPage({ kind: 'tool', name: entry.tool.name, signIn })}
          />
        )
        break
      // oxlint-disable-next-line typescript/switch-exhaustiveness-check -- a new connector must fail the type check here, not vanish.
      default:
        entry satisfies never
    }
  }
  return rows
}

function composioProblemLine(problem: 'key' | 'unread', t: Translate): string {
  return problem === 'key'
    ? t('bots.composio.keyRejected', 'Key not accepted')
    : t('bots.composio.signInsUnreadShort', 'Couldn’t read sign-ins')
}

/** Orgs taken off the bot that still have Orca installed, each with Add back. */
function removedGitHubRows(input: ConnectorRowsInput): ReactNode[] {
  const { bot, githubState, t } = input
  const removed = bot.github?.removedInstallationIds ?? []
  const { save, setConnection } = input
  if (bot.shareViewer && !setConnection) {
    return []
  }
  const addBack = (id: string) =>
    bot.shareViewer
      ? setConnection?.({ source: 'github', id, on: true })
      : save?.({ github: { removedInstallationIds: removed.filter((entry) => entry !== id) } })
  return (githubState?.account ? githubState.installations : [])
    .filter((entry) => removed.includes(entry.installationId))
    .map((org) => (
      <ListRow
        key={`github-removed:${org.installationId}`}
        leading={<MobileConnectorLogo source="github" size={ICON} />}
        title={`${BOT_CONNECTOR_NAMES.github}${t('bots.connector.titleSeparator', ' · ')}${org.accountLogin}`}
        accessory={
          <MobileBotTextButton
            label={t('bots.connectors.addBack', 'Add back')}
            accessibilityLabel={t('bots.connectors.addBackNamed', 'Add {{name}} back', {
              name: org.accountLogin
            })}
            disabled={!save}
            // Puts the bot back in the org with no GitHub trip.
            onPress={() => addBack(org.installationId)}
          />
        }
      />
    ))
}
