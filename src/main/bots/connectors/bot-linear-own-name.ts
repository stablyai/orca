// `orca linear` for a bot no Linear account is connected for, in its chats and its workers': Orca
// Cloud does the work as the workspace's Orca app, under the bot's own name.
import type * as z from 'zod'
import { botLinearWorkspaces, type Bot, type BotLinearLink } from '#shared/bot-types'
import { orcaCloudNeedsSignIn } from '#shared/bots/hosts/host-orca-sign-in'
import { CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE } from '#shared/connectors/connector-works-as'
import {
  CONNECTOR_PATHS,
  type ConnectorConversation,
  type ConnectorTurnFor
} from '#shared/connectors/connector-cloud-contract'
import { cloudConversation } from '#shared/connectors/connector-cloud-schemas'
import { LinearOwnNameAnswer, type LinearOwnNameWork } from '#shared/connectors/linear-own-name'
import type { LinearWorkspaceCandidate } from '#shared/linear/agent-result-types'
import type { ConnectorTurnPerson } from '../../connector-cloud/connector-actions'
import { postWithRetries } from '../../connector-cloud/connector-replies'
import { chatPaneKey } from '../../external-conversations/external-conversation-chat'
import { readLinearSignIn } from '../../linear/accounts/linear-sign-in'
import { getWorkspaceState } from '../../linear/accounts/linear-workspace-registry'
import { linearError } from '../../linear/issues/context/linear-access-errors'
import { getActiveRpcAgentSessionId } from '../../runtime/rpc/callers/active-call'
import type { RpcContext } from '../../runtime/rpc/core'
import { readActingSessionRecord } from '../../runtime/rpc/orchestration/callers/orchestration-session-caller'
import { signedOutError } from '../../runtime/rpc/methods/connectors/connector-act-error'
import { botOfCaller } from '../access/bot-of-caller'
import { workspaceOfConversation } from '../access/bot-stamped-askers'
import { botOfWorkerChat } from '../github/bot-of-worker-chat'
import { orcaSignInServer } from '../hosts/orca-sign-in-server'
import { helperWorksFor, turnPersonOf, whomByAccess, whomReadIsFor } from '../turns/bot-read-for'
import { linearWorksAs } from './bot-linear-works-as'

type Context = Pick<RpcContext, 'runtime' | 'signal'>

/** The run that asks, from which the cloud decides what it may see. */
type Run = {
  conversation?: ConnectorConversation
  turnId?: number
  turnFor?: ConnectorTurnFor
  turnPerson?: ConnectorTurnPerson
}
type Caller = { bot: Bot; wokenIn?: string | null; run: () => Promise<Run> }

/** `urlKey`: linear.app/<urlKey>, as an issue's link names it. */
type NamedWorkspace = { workspaceId?: string; urlKey?: string | null }

export type LinearOwnName = {
  bot: Bot
  workspace: LinearWorkspaceCandidate
  ask: <T extends z.ZodType>(work: LinearOwnNameWork, result: T) => Promise<z.infer<T>>
}

/** The cloud doesn't have it on for this account any more, so the computer's Linear counts as before. */
class OwnNameOff extends Error {}

/** `under` the bot's own name where no account is connected for the calling bot, else `asToday`. */
export async function underLinearOwnName<T>(
  context: Context,
  named: NamedWorkspace,
  under: (own: LinearOwnName) => Promise<T>,
  asToday: () => Promise<T>
): Promise<T> {
  const own = await linearOwnName(context, named)
  if (!own) {
    return asToday()
  }
  try {
    return await under(own)
  } catch (error) {
    if (error instanceof OwnNameOff) {
      return asToday()
    }
    throw error
  }
}

async function linearOwnName(
  context: Context,
  named: NamedWorkspace
): Promise<LinearOwnName | null> {
  const { bots } = context.runtime.parts
  if (!bots.getConnectorCloud()?.cloudFeatures()?.has(CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE)) {
    return null
  }
  const caller = await callingBot(context)
  const link = caller && (await workspaceUnderOwnName(context, caller, named))
  return link
    ? {
        bot: caller.bot,
        workspace: { id: link.workspaceId, name: link.workspaceName },
        ask: (work, result) => askCloud(context, caller, link.workspaceId, work, result)
      }
    : null
}

/** The bot a command works for: in its own chat, or in a worker's while its task is open. */
async function callingBot({ runtime }: Context): Promise<Caller | null> {
  const sessionId = getActiveRpcAgentSessionId()
  if (!sessionId) {
    return null
  }
  const { bots, orchestration } = runtime.parts
  const own = botOfCaller(runtime, sessionId, undefined)
  const worker = own ? null : botOfWorkerChat(bots, orchestration, sessionId)
  const bot = own ?? (worker?.working ? worker.bot : null)
  if (!bot) {
    return null
  }
  // Only a chat that Orca verifies speaks for a bot; anything else is refused, not taken for the owner.
  await readActingSessionRecord(runtime, sessionId, 'linear')
  if (own) {
    const target = runtime.parts.bots
      .getExternalConversationSeam()
      ?.replyTarget(chatPaneKey(sessionId))
    const conversation = target ? cloudConversation(target.key) : null
    return {
      bot,
      wokenIn:
        conversation?.source === 'linear' ? workspaceOfConversation(conversation) : undefined,
      run: async () => {
        const { turnFor, person } = await whomReadIsFor(runtime, bot.id, sessionId, sessionId)
        const turnPerson = turnPersonOf(person)
        return {
          ...(conversation ? { conversation } : {}),
          ...(conversation && target?.turnId != null ? { turnId: target.turnId } : {}),
          // Nobody named outside a conversation is the owner, as for a channel read.
          ...(turnFor ? { turnFor } : conversation ? {} : { turnFor: 'owner' as const }),
          ...(turnPerson ? { turnPerson } : {})
        }
      }
    }
  }
  return {
    bot,
    run: async () => {
      const { asked = [], notOwner } = (await helperWorksFor(runtime, sessionId, undefined)) ?? {}
      const isOwners = !notOwner && whomByAccess(runtime, bot.id, asked).kind === 'owner'
      return { turnFor: isOwners ? 'owner' : 'someone_else' }
    }
  }
}

/** The linked workspace the bot works in under its own name; null where the computer's Linear counts. */
async function workspaceUnderOwnName(
  { runtime }: Context,
  { bot, wokenIn }: Caller,
  { workspaceId, urlKey }: NamedWorkspace
): Promise<BotLinearLink | null> {
  const onTeam = runtime.parts.bots.records.shareRoles.onTeam(bot.id)
  const links = botLinearWorkspaces(bot)
  const id = workspaceId === 'all' ? undefined : workspaceId
  const isNamed = Boolean(id ?? urlKey)
  const one = links.find((link) =>
    id
      ? link.workspaceId === id
      : urlKey
        ? link.urlKey?.toLowerCase() === urlKey.toLowerCase()
        : link.workspaceId === wokenIn
  )
  const states = await Promise.all(
    (one ? [one] : isNamed ? [] : links).map(async (link) => ({
      link,
      as: linearWorksAs(await readLinearSignIn(link.workspaceId), '', onTeam)
    }))
  )
  const hasAccount = states.some(({ as }) => as.kind === 'account')
  const stopped = states.find(({ as }) => as.kind === 'stopped')
  if (!hasAccount && stopped?.as.kind === 'stopped') {
    const whose = stopped.as.name ? ` of ${stopped.as.name}` : ''
    throw linearError(
      'linear_auth_expired',
      `The Linear sign-in${whose} stopped working. ${bot.name} does no Linear work until it is connected again, under Connectors › Linear in Orca.`
    )
  }
  if (onTeam && states.length === 0) {
    throw linearError(
      'linear_invalid_workspace',
      `${bot.name} isn't connected to ${isNamed ? 'that' : 'a'} Linear workspace. Its owner connects it under Connectors › Linear in Orca.`
    )
  }
  const signedIn =
    hasAccount ||
    // Signed in to another workspace alone, which the command may mean.
    (!onTeam && !one && (await getWorkspaceState()).workspaces.length > 0)
  if (signedIn || states.length === 0) {
    return null
  }
  if (states.length > 1) {
    throw linearError(
      'linear_workspace_ambiguous',
      `${bot.name} is in several Linear workspaces: pass --workspace with one of ${links.map((link) => `${link.workspaceId} (${link.workspaceName})`).join(', ')}.`
    )
  }
  return states[0]?.link ?? null
}

async function askCloud<T extends z.ZodType>(
  { runtime, signal }: Context,
  { bot, run }: Caller,
  workspaceId: string,
  work: LinearOwnNameWork,
  result: T
): Promise<z.infer<T>> {
  const cloud = runtime.parts.bots.getConnectorCloud()
  if (!cloud || orcaCloudNeedsSignIn(cloud.status())) {
    throw signedOutError({ server: orcaSignInServer(runtime.parts.host), botName: bot.name })
  }
  const answer = await postWithRetries(
    cloud,
    {
      path: `${CONNECTOR_PATHS.bots}/${encodeURIComponent(bot.id)}/linear/work`,
      body: { v: 1, workspaceId, ...(await run()), do: work },
      schema: LinearOwnNameAnswer
    },
    signal ?? new AbortController().signal,
    Math.random
  )
  if (!answer.ok) {
    if (answer.error === 'bot_own_name_off') {
      throw new OwnNameOff()
    }
    throw linearError(
      'linear_network_error',
      `Orca Cloud couldn't reach Linear for ${bot.name} (${answer.error ?? 'no answer'}). Try again in a moment.`
    )
  }
  if (!answer.value.ok) {
    throw refused(work, answer.value)
  }
  return result.parse(answer.value.result)
}

function refused(
  work: LinearOwnNameWork,
  { refusal, message }: { refusal: string; message: string }
): Error {
  switch (refusal) {
    case 'not_found':
      return linearError(
        work.op === 'issue' ? 'linear_issue_not_found' : 'linear_team_required',
        message
      )
    case 'ambiguous':
      return linearError('linear_team_required', message)
    case 'unavailable':
      return linearError('linear_network_error', message)
    default:
      return linearError('linear_permission_denied', message)
  }
}

/** For what the cloud doesn't do under a bot's own name. */
export function notUnderOwnName({ bot }: LinearOwnName): Error {
  return linearError(
    'linear_permission_denied',
    `${bot.name} works in Linear under its own name, as no account is connected for it. That way it can use only \`orca linear issue|search|team list\`, and \`list-issues\` with --team, --query and --limit.`
  )
}
