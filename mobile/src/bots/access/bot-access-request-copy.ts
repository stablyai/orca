// The desktop's Request access wording, from the shared table, for the phone's bot sheet.
import type { BotAccessHost } from '#shared/bots/access/bot-access-copy'
import { gitHubReachCopy } from '#shared/bots/access/bot-access-copy'
import { accessRequestIdentity, accessRequestPerson } from '#shared/bots/access/bot-access-request'
import type { ConnectorAccessRequest } from '#shared/connector-bot-access-contract'
import {
  botAccessApproval,
  botAccessGrantFacts,
  botAccessScope,
  botAccessTitleId
} from '#shared/bots/access/bot-access-grant'
import { CONNECTOR_SOURCE_NAMES } from '#shared/connectors/external-conversation-link'
import type { HostStatusReply } from '../../transport/hosts/host-status-reply-schema'
import { normalizeMachineName } from '#shared/remote-runtime/host-metadata/machine-name'
import type { AgentChatPermissionMode } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  botAccessConfirm,
  CONNECTOR_CONFIRM_COPY,
  botStartingPermission,
  type BotAccessConfirmRow,
  type BotAccessConnector
} from '#shared/bots/access/bot-access-reach'
import type { Translate } from '../../i18n/mobile-i18n'
import {
  mobileBotAccessCopy,
  mobileBotAccessNames,
  mobileBotAccessPlace
} from './mobile-bot-access-copy'

/** What the phone knows of a bot's access. */
export type PhoneAccessBot = {
  name: string
  accessHost?: BotAccessHost
  agent: string
  permissionMode?: AgentChatPermissionMode
  google?: boolean
}

/** `shownAs`: how the screen names it, for a computer reached through another, whose status isn't kept. */
export function phoneAccessHost(
  status: HostStatusReply | undefined,
  shownAs?: string
): BotAccessHost {
  return {
    kind: 'unknown',
    name: normalizeMachineName(status?.machineName) || shownAs || null
  }
}

function accessPlace(connector: string, workspace: string | null, t: Translate): string {
  return workspace ? mobileBotAccessCopy(t, 'place', { connector, workspace }) : connector
}

/** Who the connector says they are, without a real name that only repeats their name. */
function uniqueRequestIdentity(request: ConnectorAccessRequest): string {
  const { requester } = request
  const unique =
    requester.detail === accessRequestPerson(request) ? { ...requester, detail: '' } : requester
  return accessRequestIdentity({ ...request, requester: unique })
}

/** Under the person's name: who the connector says they are, and where they asked. */
export function accessRequestLine(request: ConnectorAccessRequest, t: Translate): string {
  return [
    uniqueRequestIdentity(request),
    accessPlace(CONNECTOR_SOURCE_NAMES[request.source], request.workspaceName || null, t)
  ]
    .filter(Boolean)
    .join(' · ')
}

/** One fact row of the access decision, as the desktop's confirm lists it; `warn` rows read red. */
export type AccessDecisionRow = {
  kind: BotAccessConfirmRow['kind']
  text: string
  warn?: true
  connector?: BotAccessConnector
}

/** Who would get access, from where: a request's asker, or the people picked to add. */
export type PhoneAccessGrant = {
  /** identity: who the connector says they are, when asked from a request. */
  people: readonly {
    id: string
    name: string
    identity?: string
    app?: true
    role?: true
    group?: true
  }[]
  /** What the connector goes by there, e.g. Feishu for a Lark app of that region. */
  service?: string
  connector: BotAccessConnector
  /** The account the bot works as on GitHub, where its host says. */
  gitHubAs?: string | null
  workspace: string | null
  /** A person already on the list, or a teammate, can approve too. */
  invited?: boolean
}

export function accessRequestGrant(request: ConnectorAccessRequest): PhoneAccessGrant {
  return {
    people: [
      {
        id: request.requester.id,
        name: accessRequestPerson(request),
        identity: uniqueRequestIdentity(request)
      }
    ],
    connector: request.source,
    workspace: request.workspaceName || null
  }
}

/** The desktop's "Give access" confirm: its title, who and where, the warning line in its tone, and
 *  what they reach, one line each. The bot runs on the computer, not this phone. */
export function accessDecisionCopy(
  grant: PhoneAccessGrant,
  bot: PhoneAccessBot,
  t: Translate,
  intlLocale: string
): {
  title: string
  /** The heading over the rows: what the one person can do, or what they all can. */
  whatTheyCanDo: string
  who: string
  warning: string
  tone: 'high' | 'medium'
  rows: AccessDecisionRow[]
  /** Who a role or group lets in; null for people. */
  scope: string | null
} {
  const connector = grant.service ?? CONNECTOR_SOURCE_NAMES[grant.connector]
  const { person, firstName, names, count, identity } = botAccessGrantFacts({
    botName: bot.name,
    people: grant.people,
    connector,
    workspace: grant.workspace
  })
  // Without a handle, the full name, since the title shows only the first.
  const who = person
    ? identity || (person !== firstName ? person : '')
    : mobileBotAccessNames(t, names, intlLocale)
  const scope = botAccessScope(grant.people)
  const { tone, rows } = botAccessConfirm({
    permission: botStartingPermission(bot, null),
    connector: grant.gitHubAs === null ? null : grant.connector,
    // Unknown counts, as on the desktop: the phone can't read which Google areas are on.
    google: bot.google === true
  })
  return {
    title: mobileBotAccessCopy(t, botAccessTitleId(grant.people), {
      person: firstName ?? '',
      count,
      name: bot.name
    }),
    scope: scope
      ? mobileBotAccessCopy(t, scope.id, {
          roles: mobileBotAccessNames(t, scope.names, intlLocale),
          groups: mobileBotAccessNames(t, scope.names, intlLocale),
          server: grant.workspace ?? connector,
          name: bot.name
        })
      : null,
    // Its own line for several people: "they" inside the one-person line doesn't translate.
    whatTheyCanDo: firstName
      ? mobileBotAccessCopy(t, 'whatTheyCanDo', { person: firstName })
      : t('bots.accessDecide.whatTheyCanDoMany', 'What they can do'),
    who: [who, accessPlace(connector, grant.workspace, t)].filter(Boolean).join(' · '),
    warning: mobileBotAccessCopy(
      t,
      'confirmWarning',
      mobileBotAccessPlace(t, bot.accessHost ?? { kind: 'unknown', name: null })
    ),
    tone,
    rows: rows.map((row): AccessDecisionRow => {
      switch (row.kind) {
        case 'computer':
          return { kind: row.kind, text: mobileBotAccessCopy(t, 'confirmComputer') }
        case 'no-approvals':
          return { kind: row.kind, text: mobileBotAccessCopy(t, 'confirmNoApprovals'), warn: true }
        case 'allow-list-only':
          return { kind: row.kind, text: mobileBotAccessCopy(t, 'confirmAllowListOnly') }
        case 'may-skip-approvals':
          return {
            kind: row.kind,
            text: mobileBotAccessCopy(t, 'confirmMaySkipApprovals'),
            warn: true
          }
        case 'approves': {
          const { id, ...values } = botAccessApproval(grant.people, grant.invited === true)
          return { kind: row.kind, text: mobileBotAccessCopy(t, id, values) }
        }
        case 'google':
          return { kind: row.kind, text: mobileBotAccessCopy(t, 'confirmGoogle') }
        case 'connector':
          return {
            kind: row.kind,
            connector: row.connector,
            text:
              row.connector === 'github' && grant.gitHubAs
                ? mobileBotAccessCopy(t, gitHubReachCopy(grant.gitHubAs), {
                    account: grant.gitHubAs
                  })
                : mobileBotAccessCopy(t, CONNECTOR_CONFIRM_COPY[row.connector], { name: bot.name })
          }
      }
    })
  }
}

/** A request answered elsewhere or gone by when the phone asks about it. */
export const accessRequestExpiredLine = (t: Translate): string =>
  t('bots.accessDecide.expired', 'This request was already answered or has expired.')

/** Why the host didn't save an answer. */
export function accessDecideFailureLine(
  request: ConnectorAccessRequest,
  error: string,
  t: Translate
): string {
  switch (error) {
    case 'expired':
      return accessRequestExpiredLine(t)
    case 'full':
      return mobileBotAccessCopy(t, 'full', { person: accessRequestPerson(request) })
    case 'granted_not_added':
      return t(
        'bots.accessDecide.grantedNotAdded',
        'Access was given, but {{person}} isn’t listed yet. Orca will add them.',
        { person: accessRequestPerson(request) }
      )
    case 'signed_out':
      return t(
        'bots.accessDecide.signedOut',
        'Sign in to Orca on your computer to answer requests.'
      )
    default:
      return mobileBotAccessCopy(t, 'decideFailed')
  }
}
