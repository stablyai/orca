// Who can ask on each connector: the owner's Linear and GitHub links, and the people each service finds.
// All on the phone's bot allowlist; the host answers each as BotSlackResult.
import * as z from 'zod'
import {
  ConnectorGitHubState,
  ConnectorGitHubUsersResponse
} from '../../../../src/shared/connector-bot-github-contract'
import {
  ConnectorLinearMembersResponse,
  ConnectorLinearState
} from '../../../../src/shared/connector-bot-linear-contract'
import {
  ConnectorDiscordPeopleResponse,
  ConnectorDiscordState
} from '../../../../src/shared/connector-bot-discord-contract'
import { ConnectorBotTeamsPeopleResponse } from '../../../../src/shared/connector-bot-teams-contract'
import type { IMessageCard } from '../../../../src/shared/connector-imessage-contract'
import { ConnectorBotSlackMembersResponse } from '../../../../src/shared/connector-bot-slack-contract'
import type { ConnectorWeComPeopleResult } from '../../../../src/shared/connector-bot-wecom-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'

function connectorRead<
  Method extends
    | 'bots.linear.state'
    | 'bots.github.state'
    | 'bots.slack.members'
    | 'bots.linear.members'
    | 'bots.github.users'
    | 'bots.discord.people'
    | 'bots.discord.state'
    | 'bots.telegram.people'
    | 'bots.plugin.people'
    | 'bots.lark.people'
    | 'bots.wecom.people'
    | 'bots.teams.people'
    | 'bots.imessage.setup',
  Value extends z.ZodType
>(method: Method, value: Value) {
  return bindDeferredRpcOperation(
    defineRpcOperation({
      name: method,
      method,
      acceptance: 'require-result-or-throw-message',
      barrier: 'after-caller-barrier',
      read: rpcResultVariant(
        method,
        z.union([
          z.looseObject({ ok: z.literal(true), value }),
          z.looseObject({ ok: z.literal(false), error: z.string() })
        ])
      )
    })
  )
}

// A teammate's view of a shared agent has no install address.
const TEAMMATE_INSTALL_URL = { installUrl: z.string() }

export const linearStateRead = connectorRead(
  'bots.linear.state',
  ConnectorLinearState.extend(TEAMMATE_INSTALL_URL)
)
export const gitHubStateRead = connectorRead(
  'bots.github.state',
  ConnectorGitHubState.extend(TEAMMATE_INSTALL_URL)
)
export const slackMembersRead = connectorRead(
  'bots.slack.members',
  ConnectorBotSlackMembersResponse
)
export const linearMembersRead = connectorRead(
  'bots.linear.members',
  ConnectorLinearMembersResponse
)
export const gitHubUsersRead = connectorRead('bots.github.users', ConnectorGitHubUsersResponse)

export const discordStateRead = connectorRead('bots.discord.state', ConnectorDiscordState)
export const discordPeopleRead = connectorRead(
  'bots.discord.people',
  ConnectorDiscordPeopleResponse
)
const peopleMet = z.looseObject({
  people: z.array(
    z.looseObject({
      userId: z.string(),
      name: z.string(),
      username: z.string().optional(),
      app: z.literal(true).optional().catch(undefined)
    })
  )
})
export const telegramPeopleRead = connectorRead('bots.telegram.people', peopleMet)
export const pluginPeopleRead = connectorRead('bots.plugin.people', peopleMet)
export const teamsPeopleRead = connectorRead('bots.teams.people', ConnectorBotTeamsPeopleResponse)
export const larkPeopleRead = connectorRead(
  'bots.lark.people',
  z.looseObject({
    people: z.array(
      z.looseObject({
        openId: z.string(),
        name: z.string(),
        app: z.literal(true).optional().catch(undefined)
      })
    ),
    groups: z
      .array(
        z.looseObject({
          chatId: z.string(),
          name: z.string(),
          nameShared: z.literal(true).optional().catch(undefined)
        })
      )
      .optional(),
    complete: z.boolean().optional(),
    findsColleagues: z.boolean().optional().catch(undefined),
    searchFailed: z.literal(true).optional().catch(undefined)
  })
)
// Only what the phone lists it by; the rest is the computer's to show.
const iMessageCard = z.looseObject({ botId: z.string(), status: z.string() })
/** Which of the host's bots iMessage answers for; the phone only ever asks for `state`. */
export const iMessageRead = connectorRead(
  'bots.imessage.setup',
  z.custom<IMessageCard>((card) => iMessageCard.safeParse(card).success).nullable()
)

const wecomPeopleResultSchema: z.ZodType<ConnectorWeComPeopleResult> = z.looseObject({
  people: z.array(z.looseObject({ userId: z.string(), name: z.string() })),
  groups: z.array(z.looseObject({ chatId: z.string(), name: z.string() })).optional()
})

export const wecomPeopleRead = connectorRead('bots.wecom.people', wecomPeopleResultSchema)
