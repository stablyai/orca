// `orca linear` for a bot no Linear account is connected for, in its chats and its workers': Orca
// Cloud does the work as the workspace's Orca app, under the bot's own name.
import type * as z from 'zod'
import { botLinearWorkspaces, type Bot, type BotLinearLink } from '#shared/bot-types'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { awaitWithinDeadline } from '#shared/concurrency/promise-timeout-fallback'
import { orcaCloudNeedsSignIn } from '#shared/bots/hosts/host-orca-sign-in'
import { CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE } from '#shared/connectors/connector-works-as'
import {
  CONNECTOR_PATHS,
  type ConnectorConversation,
  type ConnectorTurnFor
} from '#shared/connectors/connector-cloud-contract'
import { cloudConversation } from '#shared/connectors/connector-cloud-schemas'
import { LinearOwnNameAnswer, type LinearOwnNameWork } from '#shared/connectors/linear-own-name'
import type { LinearErrorCode } from '#shared/linear/agent-access'
import type { LinearWorkspaceCandidate } from '#shared/linear/agent-result-types'
import type { ConnectorTurnPerson } from '../../connector-cloud/connector-actions'
import { UNREADABLE_ANSWER } from '../../connector-cloud/connector-cloud-request'
import { missesFirstAnswer } from '../../connector-cloud/connector-first-answer'
import { postWithRetries } from '../../connector-cloud/connector-replies'
import { chatPaneKey } from '../../external-conversations/external-conversation-chat'
import { readLinearSignIn } from '../../linear/accounts/linear-sign-in'
import { getStatus } from '../../linear/accounts/linear-account-client'
import { linearError } from '../../linear/issues/context/linear-access-errors'
import {
  getActiveRpcAgentSessionId,
  getActiveRpcCaller
} from '../../runtime/rpc/callers/active-call'
import type { RpcContext } from '../../runtime/rpc/core'
import { readActingSessionRecord } from '../../runtime/rpc/orchestration/callers/orchestration-session-caller'
import {
  actFailure,
  signedOutError
} from '../../runtime/rpc/methods/connectors/connector-act-error'
import { botOfCaller } from '../access/bot-of-caller'
import { workspaceOfConversation } from '../access/bot-stamped-askers'
import { botOfWorker } from '../github/bot-of-worker-chat'
import { orcaSignInServer } from '../hosts/orca-sign-in-server'
import { turnPersonOf, whomByAccess, whomReadIsFor } from '../turns/bot-read-for'
import { linearWorksAs } from './bot-linear-works-as'

type Context = Pick<RpcContext, 'runtime' | 'signal' | 'orchestrationCompatibilityEvidence'>

/** The run that asks, from which the cloud decides what it may see. */
type Run = {
  conversation?: ConnectorConversation
  turnId?: number
  turnFor?: ConnectorTurnFor
  turnPerson?: ConnectorTurnPerson
}
type Caller = {
  bot: Bot
  sessionId?: string
  onTeam: boolean
  askers?: readonly BotRequestAsker[]
  wokenIn?: string | null
  run: () => Promise<Run>
}

/** `urlKey`: linear.app/<urlKey>, as an issue's link names it. */
type NamedWorkspace = { workspaceId?: string | null; urlKey?: string | null }

// The command line waits 75 seconds for a change, so the answer on how to go on must come before. One end
// for all a command does: reading, waiting, renewing the sign-in and changing.
const COMMAND_MS = 65_000
// Making an issue takes the cloud several calls to Linear; with less left, no change is begun.
const CHANGE_MS = 30_000

export type LinearOwnName = {
  bot: Bot
  workspace: LinearWorkspaceCandidate & { urlKey?: string }
  /** Everyone a worker's task acts for; a bot's own chat names them by its turn. */
  askers?: readonly BotRequestAsker[]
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
  const ends = Date.now() + COMMAND_MS
  const link = caller && (await workspaceUnderOwnName(caller, await named()))
  if (!link) {
    return asToday()
  }
  const own: LinearOwnName = {
    bot: caller.bot,
    askers: caller.askers,
    workspace: {
      id: link.workspaceId,
      name: link.workspaceName,
      ...(link.urlKey ? { urlKey: link.urlKey } : {})
    },
    ask: (work, result) => askCloud(context, caller, link.workspaceId, work, result, ends)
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

/** A read that names no workspace, in a bot's chat: in the one the bot was woken in, else its only linked
 *  one, and not in whichever its owner has selected in Orca. Only where the computer is signed in to it. */
export async function inBotsLinearWorkspace<T extends { workspaceId?: string }>(
  context: Context,
  params: T
): Promise<T> {
  const features = context.runtime.parts.bots.getConnectorCloud()?.cloudFeatures()
  const isOn = features?.has(CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE) === true
  const caller = params.workspaceId ? null : callingBot(context, isOn)
  const links = caller ? botLinearWorkspaces(caller.bot) : []
  const link =
    links.find(({ workspaceId }) => workspaceId === caller?.wokenIn) ??
    (links.length === 1 ? links[0] : undefined)
  const signIn = link ? await readLinearSignIn(link.workspaceId) : null
  return signIn && !signIn.stopped ? { ...params, workspaceId: signIn.id } : params
}

/** The bot a command works for, where the cloud has its own name on; null for anybody else. */
export async function botOwnNameIsOnFor(context: Context): Promise<Caller | null> {
  const cloud = context.runtime.parts.bots.getConnectorCloud()
  const isOn = () => cloud?.cloudFeatures()?.has(CONNECTOR_CLOUD_BOT_OWN_NAME_FEATURE)
  const caller = !cloud || isOn() === false ? null : callingBot(context, isOn() === true)
  if (!caller) {
    return null
  }
  // A team's bot waits here, so that it never takes its owner's sign-in before the cloud has answered.
  if (caller.onTeam && cloud && (await missesFirstAnswer(cloud, context.signal))) {
    throw linearError(
      'linear_network_error',
      `${caller.bot.name} can't reach Linear yet, as Orca Cloud hasn't answered. Try again in a moment.`
    )
  }
  if (!isOn()) {
    return null
  }
  // Only a chat that Orca verifies speaks for a bot; anything else is refused, not taken for the owner.
  if (caller.sessionId) {
    await readActingSessionRecord(context.runtime, caller.sessionId, 'linear')
  }
  return caller
}

/** The bot a command works for: in its own chat, or for a worker while its task is open. */
function callingBot(
  { runtime, orchestrationCompatibilityEvidence }: Context,
  isOn: boolean
): Caller | null {
  const sessionId = getActiveRpcAgentSessionId()
  // A paired client's terminals are not this computer's. None is looked up before the cloud has it on.
  const terminal =
    isOn && getActiveRpcCaller()?.kind === 'local-cli'
      ? orchestrationCompatibilityEvidence
      : undefined
  if (!sessionId && !terminal) {
    return null
  }
  const { bots } = runtime.parts
  const own = botOfCaller(runtime, sessionId, undefined)
  const worker = own ? null : botOfWorker(runtime, sessionId, terminal)
  const bot = own ?? (worker?.working ? worker.bot : null)
  if (!bot) {
    return null
  }
  const caller = { bot, sessionId, onTeam: bots.records.shareRoles.onTeam(bot.id) }
  if (own && sessionId) {
    const target = runtime.parts.bots
      .getExternalConversationSeam()
      ?.replyTarget(chatPaneKey(sessionId))
    const conversation = target ? cloudConversation(target.key) : null
    return {
      ...caller,
      wokenIn:
        conversation?.source === 'linear' ? workspaceOfConversation(conversation) : undefined,
      run: async () => {
        const read = await whomReadIsFor(runtime, bot.id, sessionId, sessionId)
        // Nobody named is the owner outside any app's conversation, as for a channel read. An app this
        // computer serves itself has one the cloud doesn't know, so there it is said here.
        const isOwners = !target || read.whom.kind === 'owner'
        const turnFor =
          read.turnFor ?? (conversation ? undefined : isOwners ? 'owner' : 'someone_else')
        const turnPerson = turnPersonOf(read.person)
        return {
          ...(conversation ? { conversation } : {}),
          ...(conversation && target?.turnId != null ? { turnId: target.turnId } : {}),
          ...(turnFor ? { turnFor } : {}),
          ...(turnPerson ? { turnPerson } : {})
        }
      }
    }
  }
  return {
    ...caller,
    askers: worker?.actsFor,
    run: async () => {
      const now = botOfWorker(runtime, sessionId, terminal)
      if (!now?.working || now.taskId !== worker?.taskId) {
        throw linearError(
          'linear_permission_denied',
          'The task this command ran for has ended or changed. Nothing was sent to Linear.'
        )
      }
      // Not by who asked alone: the turn that started it may have been held to somebody else too.
      const { actsFor } = now
      // Each by themselves, as somebody Orca can't name beside the owner would pass for them.
      const isOwners = actsFor.every((one) => whomByAccess(runtime, bot.id, [one]).kind === 'owner')
      return { turnFor: isOwners && actsFor.length > 0 ? 'owner' : 'someone_else' }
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
  const key = urlKey?.toLowerCase()
  const isNamed = Boolean(id ?? key)
  if (!onTeam && !id && (key || workspaceId === 'all')) {
    // Its owner's sign-ins, all of them or the one an address names, wherever it was woken.
    const { workspaces = [] } = await getStatus()
    const isMeant = (address?: string) => !key || address?.toLowerCase() === key
    if (workspaces.some((one) => !one.credentialError && isMeant(one.organizationUrlKey))) {
      return null
    }
  }
  const one = links.find((link) =>
    id
      ? link.workspaceId === id
      : key
        ? link.urlKey?.toLowerCase() === key
        : workspaceId !== 'all' && link.workspaceId === wokenIn
  )
  // Links kept by an older Orca don't say their address, so a link may mean any of them.
  const unsaid = !id && key ? links.filter((link) => !link.urlKey) : []
  const possible = one ? [one] : isNamed ? unsaid : links
  if (possible.length === 0 && onTeam) {
    throw linearError(
      'linear_invalid_workspace',
      `${bot.name} isn't connected to ${isNamed ? 'that' : 'a'} Linear workspace. Its owner connects it under Connectors › Linear in Orca.`
    )
  }
  const signIns = await Promise.all(
    possible.map(async (link) =>
      // A team's bot never uses it, so one that can't be read stops none of its commands.
      linearWorksAs(onTeam ? null : await readLinearSignIn(link.workspaceId), '', onTeam)
    )
  )
  // One that works counts before one that stopped, in whichever order they are linked.
  if (signIns.some((as) => as.kind === 'account')) {
    return null
  }
  const stopped = signIns.find((as) => as.kind === 'stopped')
  if (stopped) {
    const whose = stopped.name ? ` of ${stopped.name}` : ''
    throw linearError(
      'linear_auth_expired',
      `The Linear sign-in${whose} stopped working. ${bot.name} does no Linear work until it is connected again, under Connectors › Linear in Orca.`
    )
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
  result: T,
  ends: number
): Promise<z.infer<T>> {
  const cloud = runtime.parts.bots.getConnectorCloud()
  const host = { server: orcaSignInServer(runtime.parts.host), botName: bot.name }
  if (!cloud || orcaCloudNeedsSignIn(cloud.status())) {
    throw signedOutError(host)
  }
  if (isTooLong(work)) {
    throw linearError('linear_write_failed', 'A name, title or search can have 256 characters.')
  }
  const path = `${CONNECTOR_PATHS.bots}/${encodeURIComponent(bot.id)}/linear/work`
  const body = { v: 1, workspaceId, ...(await run()), do: work }
  const left = ends - Date.now()
  if (left < (isChange(work) ? CHANGE_MS : 1)) {
    throw linearError(
      'linear_timeout',
      'Orca Cloud took too long to answer. Nothing was changed in Linear. Try again in a moment.'
    )
  }
  const ended = AbortSignal.any([AbortSignal.timeout(left), ...(signal ? [signal] : [])])
  // A change goes out once: after a lost answer nothing may be sent again, under any name.
  const sent = isChange(work)
    ? cloud.call(path, body, LinearOwnNameAnswer, { signal: ended, timeoutMs: left })
    : postWithRetries(cloud, { path, body, schema: LinearOwnNameAnswer }, ended, Math.random)
  const inTime = await awaitWithinDeadline(sent, ends, Date.now)
  const answer = inTime.ok ? inTime.value : UNREADABLE_ANSWER
  if (!answer.ok) {
    if (answer.error === 'bot_own_name_off') {
      throw new OwnNameOff()
    }
    throw unanswered(work, workspaceId, answer, host)
  }
  if (!answer.value.ok) {
    throw refused(work, workspaceId, answer.value)
  }
  const read = result.safeParse(answer.value.result)
  if (!read.success) {
    if (isChange(work)) {
      throw unconfirmed(work, workspaceId)
    }
    throw linearError('linear_network_error', "Orca Cloud's answer about Linear was unreadable.")
  }
  return read.data
}

const isTooLong = ({ op: _op, ...work }: LinearOwnNameWork): boolean =>
  Object.entries(work).some(
    ([key, value]) =>
      key !== 'body' &&
      key !== 'after' &&
      [value].flat().some((one) => typeof one === 'string' && one.trim().length > 256)
  )

function unanswered(
  work: LinearOwnNameWork,
  workspaceId: string,
  answer: Parameters<typeof actFailure>[2],
  host: Parameters<typeof actFailure>[3]
): Error {
  const { status, error } = answer
  const mayHaveLanded = status === null || status === 408 || status >= 500
  if (mayHaveLanded && isChange(work)) {
    return unconfirmed(work, workspaceId)
  }
  if (mayHaveLanded || status === 429) {
    return linearError(
      'linear_network_error',
      `Orca Cloud couldn't reach Linear for ${host.botName} (${error ?? 'no answer'}). Try again in a moment.`
    )
  }
  if (error === 'invalid_request') {
    return linearError(
      'linear_permission_denied',
      `Orca Cloud doesn't take this command for ${host.botName} yet. Nothing was changed in Linear.`
    )
  }
  return error === 'client_too_old'
    ? linearError(
        'linear_permission_denied',
        `This Orca is too old to work in Linear as ${host.botName}. Update Orca, then try again.`
      )
    : actFailure(work.op, undefined, answer, host)
}

/** As with a person's sign-in: `writeId` where the same command may be sent again, else only a look. */
function unconfirmed(work: Change, workspaceId: string, message?: string): Error {
  const retry =
    work.op === 'set'
      ? `Run \`orca linear issue ${work.issue} --workspace ${workspaceId} --json\` and check it before retrying.`
      : `Retry once with the same text and options as \`orca linear ${work.op === 'comment' ? `comment add ${work.issue}` : 'create'} --workspace=${workspaceId} --write-id=${work.writeId}\`: that makes no second one.`
  return linearError(
    'linear_write_unconfirmed',
    message ?? 'Linear may have applied the write, but Orca could not confirm it.',
    {
      workspaceId,
      ...('writeId' in work ? { writeId: work.writeId } : {}),
      ...('issue' in work ? { issueIdentifier: work.issue } : {}),
      nextSteps: [retry]
    }
  )
}

type Change = Extract<LinearOwnNameWork, { op: 'comment' | 'create' | 'create_sub_issue' | 'set' }>
const isChange = (work: LinearOwnNameWork): work is Change =>
  work.op === 'comment' ||
  work.op === 'create' ||
  work.op === 'create_sub_issue' ||
  work.op === 'set'

const REFUSAL_CODES: Readonly<Record<string, LinearErrorCode>> = {
  unavailable: 'linear_network_error',
  refused: 'linear_write_failed',
  invalid_args: 'linear_write_failed'
}

function refused(
  work: LinearOwnNameWork,
  workspaceId: string,
  { refusal, message }: { refusal: string; message: string }
): Error {
  if (refusal === 'unconfirmed' && isChange(work)) {
    return unconfirmed(work, workspaceId, work.op === 'set' ? message : undefined)
  }
  const isNamed = refusal === 'not_found' || refusal === 'ambiguous'
  // A team, status, person or label of a change: only the message says which.
  const named =
    work.op === 'create' || work.op === 'create_sub_issue' || work.op === 'set'
      ? 'linear_write_failed'
      : 'issue' in work
        ? 'linear_issue_not_found'
        : 'linear_team_required'
  const code = isNamed ? named : REFUSAL_CODES[refusal]
  return linearError(code ?? 'linear_permission_denied', message)
}

/** For what the cloud doesn't do under a bot's own name. */
export function notUnderOwnName({ bot }: Pick<LinearOwnName, 'bot'>): Error {
  return linearError(
    'linear_permission_denied',
    `${bot.name} works in Linear under its own name, as no account is connected for it. That way \`orca linear\` can do only: issue, search, team list, list-issues (--team, --query, --limit, --cursor), comment add, create (without --project, --estimate, --due-date and --assignee me), status set, assignee set --to-id, assignee clear, label add and label remove.`
  )
}
