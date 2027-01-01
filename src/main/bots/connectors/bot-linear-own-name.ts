// `orca linear` for a bot no Linear account is connected for, in its chats and its workers': Orca
// Cloud does the work as the workspace's Orca app, under the bot's own name.
import type * as z from 'zod'
import { botLinearWorkspaces, type Bot, type BotLinearLink } from '#shared/bot-types'
import { delayUnlessAborted } from '#shared/concurrency/abort-aware-delay'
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
import { getStatus } from '../../linear/accounts/linear-account-client'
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
type Caller = {
  bot: Bot
  sessionId: string
  onTeam: boolean
  wokenIn?: string | null
  run: () => Promise<Run>
}

/** `urlKey`: linear.app/<urlKey>, as an issue's link names it. */
type NamedWorkspace = { workspaceId?: string | null; urlKey?: string | null }

// A computer that just started hears from the cloud within a few seconds.
const FIRST_ANSWER_WAIT_MS = 5_000
const ASK_AGAIN_MS = 200

export type LinearOwnName = {
  bot: Bot
  workspace: LinearWorkspaceCandidate
  ask: <T extends z.ZodType>(work: LinearOwnNameWork, result: T) => Promise<z.infer<T>>
}

/** The cloud doesn't have it on for this account any more, so the computer's Linear counts as before. */
class OwnNameOff extends Error {}

/** `under` the bot's own name where no account is connected for the calling bot, else `asToday`.
 *  `named`: the workspace the command names, read only for a bot. */
export async function underLinearOwnName<T>(
  context: Context,
  named: () => NamedWorkspace | Promise<NamedWorkspace>,
  under: (own: LinearOwnName) => Promise<T>,
  asToday: () => Promise<T>
): Promise<T> {
  const caller = await botOwnNameIsOnFor(context)
  const link = caller && (await workspaceUnderOwnName(caller, await named()))
  if (!link) {
    return asToday()
  }
  const own: LinearOwnName = {
    bot: caller.bot,
    workspace: { id: link.workspaceId, name: link.workspaceName },
    ask: (work, result) => askCloud(context, caller, link.workspaceId, work, result)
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

/** The bot a command works for, where the cloud has its own name on; null for anybody else. */
export async function botOwnNameIsOnFor(context: Context): Promise<Caller | null> {
  const cloud = context.runtime.parts.bots.getConnectorCloud()
  const isOn = () => cloud?.cloudFeatures()?.has(CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE)
  const caller = isOn() === false ? null : callingBot(context)
  if (!caller) {
    return null
  }
  if (isOn() === undefined) {
    // Before the cloud's first answer a team's bot waits, so that it never takes its owner's sign-in.
    if (!caller.onTeam || !cloud || cloud.isIdle() || orcaCloudNeedsSignIn(cloud.status())) {
      return null
    }
    const until = Date.now() + FIRST_ANSWER_WAIT_MS
    while (isOn() === undefined && Date.now() < until && !context.signal?.aborted) {
      await delayUnlessAborted(ASK_AGAIN_MS, context.signal ?? new AbortController().signal)
    }
    if (isOn() === undefined) {
      throw linearError(
        'linear_network_error',
        `${caller.bot.name} can't reach Linear yet, as Orca Cloud hasn't answered. Try again in a moment.`
      )
    }
  }
  if (!isOn()) {
    return null
  }
  // Only a chat that Orca verifies speaks for a bot; anything else is refused, not taken for the owner.
  await readActingSessionRecord(context.runtime, caller.sessionId, 'linear')
  return caller
}

/** The bot a command works for: in its own chat, or in a worker's while its task is open. */
function callingBot({ runtime }: Context): Caller | null {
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
  const caller = { bot, sessionId, onTeam: bots.records.shareRoles.onTeam(bot.id) }
  if (own) {
    const target = runtime.parts.bots
      .getExternalConversationSeam()
      ?.replyTarget(chatPaneKey(sessionId))
    const conversation = target ? cloudConversation(target.key) : null
    return {
      ...caller,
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
    ...caller,
    run: async () => {
      const { asked = [], notOwner } = (await helperWorksFor(runtime, sessionId, undefined)) ?? {}
      const isOwners = !notOwner && whomByAccess(runtime, bot.id, asked).kind === 'owner'
      return { turnFor: isOwners ? 'owner' : 'someone_else' }
    }
  }
}

/** The linked workspace the bot works in under its own name; null where the computer's Linear counts. */
async function workspaceUnderOwnName(
  { bot, onTeam, wokenIn }: Caller,
  { workspaceId, urlKey }: NamedWorkspace
): Promise<BotLinearLink | null> {
  const links = botLinearWorkspaces(bot)
  const id = workspaceId === 'all' ? undefined : workspaceId
  const isNamed = Boolean(id ?? urlKey)
  if (!onTeam && !isNamed) {
    // Its owner's sign-ins, all of them, wherever it was woken.
    const { workspaces = [] } = await getStatus()
    if (workspaces.some(({ credentialError }) => !credentialError)) {
      return null
    }
  }
  const one = links.find((link) =>
    id
      ? link.workspaceId === id
      : urlKey
        ? link.urlKey?.toLowerCase() === urlKey.toLowerCase()
        : link.workspaceId === wokenIn
  )
  const possible = one ? [one] : isNamed ? [] : links
  if (possible.length === 0 && onTeam) {
    throw linearError(
      'linear_invalid_workspace',
      `${bot.name} isn't connected to ${isNamed ? 'that' : 'a'} Linear workspace. Its owner connects it under Connectors › Linear in Orca.`
    )
  }
  for (const link of possible) {
    const as = linearWorksAs(await readLinearSignIn(link.workspaceId), '', onTeam)
    if (as.kind === 'account') {
      return null
    }
    if (as.kind === 'stopped') {
      const whose = as.name ? ` of ${as.name}` : ''
      throw linearError(
        'linear_auth_expired',
        `The Linear sign-in${whose} stopped working. ${bot.name} does no Linear work until it is connected again, under Connectors › Linear in Orca.`
      )
    }
  }
  if (possible.length > 1) {
    throw linearError(
      'linear_workspace_ambiguous',
      `${bot.name} is in several Linear workspaces: pass --workspace with one of ${links.map((link) => `${link.workspaceId} (${link.workspaceName})`).join(', ')}.`
    )
  }
  return possible[0] ?? null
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
export function notUnderOwnName({ bot }: Pick<LinearOwnName, 'bot'>): Error {
  return linearError(
    'linear_permission_denied',
    `${bot.name} works in Linear under its own name, as no account is connected for it. That way it can use only \`orca linear issue|search|team list\`, and \`list-issues\` with --team, --query, --limit and --cursor.`
  )
}
