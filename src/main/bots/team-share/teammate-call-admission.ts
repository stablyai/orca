// A workspace teammate's call, once its method is admitted by its teammate class. A trusted
// teammate has the owner's access: a call runs as the owner's would, whatever it names, and only what
// a `filtered` list answers is kept to the agent's workspaces (scoped is what the host
// lists, not what it refuses). The shared agent itself, its views and the caller's own connection
// keep the share guard every teammate has, so the tier only ever adds to what a teammate may do.
import { isDeepStrictEqual } from 'node:util'
import type { RpcContext, RpcMethod, RpcStreamingMethod } from '../../runtime/rpc/core'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import {
  TEAMMATE_ACCOUNT_WIDE,
  TEAMMATE_SHARED_AGENT_ONLY,
  teammateMethodClass,
  writesHostTabList,
  writesNamedTabList
} from './teammate-rules'
import {
  botDiscordServers,
  botLarkApps,
  botLinearWorkspaces,
  botSlackApps,
  botTeamsCompanies,
  botTelegramBots,
  type Bot
} from '#shared/bot-types'
import {
  CONNECTOR_SOURCES,
  type ConnectorSource
} from '#shared/connectors/external-conversation-link'
import { unsettledQueuedMessages } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-stop'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { botOfSession } from '../chats/bot-session-tabs'
import { botShareReachesSession } from './bot-share-chats'
import { resolveItem } from '../../runtime/rpc/methods/bots/items/write-support'
import { webhookAgentOf } from '../../runtime/rpc/methods/bots/composio/composio-ingress'
import {
  admitBotShareCall,
  refuseBotShareCall,
  type BotShareRefusal
} from '../../runtime/rpc/dispatch/bot-share-call-admission'
import { SHARE_BY_BOT_FOLDER } from '#shared/bots/sharing/bot-share-rpc-methods'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '#shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { isAutomationWrite } from '#shared/bots/sharing/member-refused-commands'
import { savesWhatMembersMayNot, type SavedAutomationFields } from './teammate-automations'
import { namesHome } from './bot-share-folder'
import { actingShareScopeOf } from './teammate-view-caller'
import { onlyOwnerConnects } from './bot-share-scoped-view'
import { isWorkOf, workPersonOfSession } from './work-person'
import { SessionWorkersParams } from '#shared/rpc-contract/orchestration/orchestration-worker-release-schemas-params'
import { withTeammateLists } from './teammate-workspace-lists'
import { withWireWorkspaces } from './teammate-wire-workspaces'
import { withTeammateForwards } from './teammate-emulator-forwards'

import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

type Admitted = { method: RpcMethod | RpcStreamingMethod; params: unknown }

const NamedWorkspace = lazyZodSchema(() =>
  z.looseObject({
    worktree: z.string().optional().catch(undefined),
    target: z
      .looseObject({ worktree: z.string().optional().catch(undefined) })
      .optional()
      .catch(undefined)
  })
)

/** The workspace a call names: `worktree`, or a launch `target`'s. A target that makes a new
 *  workspace names it too (`new`); `none` leaves the host's window to pick one. */
function namedWorktree(params: unknown): { worktree: string } | 'new' | 'none' {
  const named = NamedWorkspace.safeParse(params).data
  const worktree = named?.worktree ?? named?.target?.worktree
  return worktree !== undefined ? { worktree } : named?.target ? 'new' : 'none'
}

const NamedAgent = lazyZodSchema(() =>
  z.looseObject({
    botId: z.string().nullable().optional().catch(undefined),
    hookId: z.string().optional().catch(undefined),
    botToken: z.unknown().optional(),
    callerSessionId: z.string().optional().catch(undefined),
    workspaceId: z.string().optional().catch(undefined),
    teamId: z.string().optional().catch(undefined),
    guildId: z.string().optional().catch(undefined),
    companyId: z.string().optional().catch(undefined),
    telegramBotId: z.string().optional().catch(undefined),
    appId: z.string().optional().catch(undefined)
  })
)

type LinkParam = 'workspaceId' | 'teamId' | 'guildId' | 'companyId' | 'telegramBotId' | 'appId'

/** What each connector's calls name a link by, and the agent's own; null when they name none. A
 *  teammate's call names only the shared agent's. A new connector needs its row, or the build fails. */
const CONNECTOR_LINKS: Record<
  ConnectorSource,
  { param: LinkParam; idsOf: (bot: Bot) => string[] } | null
> = {
  slack: { param: 'teamId', idsOf: (bot) => botSlackApps(bot).map((app) => app.teamId) },
  linear: {
    param: 'workspaceId',
    idsOf: (bot) => botLinearWorkspaces(bot).map((workspace) => workspace.workspaceId)
  },
  discord: {
    param: 'guildId',
    idsOf: (bot) => botDiscordServers(bot).map((server) => server.guildId)
  },
  teams: {
    param: 'companyId',
    idsOf: (bot) => botTeamsCompanies(bot).map((company) => company.companyId)
  },
  telegram: {
    param: 'telegramBotId',
    idsOf: (bot) => botTelegramBots(bot).map((link) => link.telegramBotId)
  },
  lark: { param: 'appId', idsOf: (bot) => botLarkApps(bot).map((app) => app.appId) },
  github: null,
  imessage: null,
  plugin: null
}

/** These may name a link the agent doesn't have yet, and act on the `botId` they name alone. */
const KEPT_TO_AGENT_ITSELF: ReadonlySet<string> = new Set([
  'bots.slack.state',
  'bots.slack.setUpApp',
  'bots.slack.setUpAppForAccount',
  'bots.slack.handOff',
  'bots.slack.adoptApp',
  'bots.slack.remove',
  'bots.slack.setPostAs',
  'bots.lark.connectManual'
])

/** Rule 1: an agent call names nothing but the shared agent; an agent's token is the agent's own,
 *  never a teammate's to send. */
function namesAnotherAgent(
  context: RpcContext,
  scope: BotShareCallerScope,
  methodName: string,
  params: unknown
): boolean {
  if (!TEAMMATE_SHARED_AGENT_ONLY.has(methodName)) {
    return false
  }
  const named = NamedAgent.safeParse(params).data ?? {}
  if (named.botToken !== undefined || (named.botId !== undefined && named.botId !== scope.botId)) {
    return true
  }
  if (
    named.callerSessionId !== undefined &&
    botOfSession(context.runtime.parts.bots.records, named.callerSessionId)?.id !== scope.botId
  ) {
    return true
  }
  const source = CONNECTOR_SOURCES.find((entry) => methodName.startsWith(`bots.${entry}.`))
  const link = source ? CONNECTOR_LINKS[source] : null
  const linkId = link ? named[link.param] : undefined
  if (link && linkId !== undefined && !KEPT_TO_AGENT_ITSELF.has(methodName)) {
    const bot = context.runtime.parts.bots.records.list().find((entry) => entry.id === scope.botId)
    if (!bot || !link.idsOf(bot).includes(linkId)) {
      return true
    }
  }
  return named.hookId !== undefined && webhookAgentOf(context.runtime, named.hookId) !== scope.botId
}

/** Rule 4: in their own Home a teammate's tab writes land in their own workspace; the host's list
 *  methods still refuse it there. Rule 3: a teammate never opens a tab in whatever workspace the host's
 *  window shows, so a tab-list write naming none is refused. */
async function writesHostTabsInOwnHome(
  context: RpcContext,
  scope: BotShareCallerScope,
  methodName: string,
  params: unknown
): Promise<boolean> {
  if (!writesNamedTabList(methodName)) {
    return false
  }
  const named = namedWorktree(params)
  return (
    named === 'none' ||
    // A view of the owner's own workspace writes the host's list there, as a worker workspace's.
    (writesHostTabList(methodName) &&
      named !== 'new' &&
      !scope.viewsOwnerList &&
      (await context.runtime.parts.tabs.callerTabLists.namesOwnHome(named.worktree, scope)))
  )
}

/** Every step of setting up one of these apps. */
const CONNECTS_CHAT_APP =
  /^bots\.(telegram\.(startPairing|pollPairing|clearWebhookAndConnect|connectToken|claimState)|lark\.(startQr|pollQr|connectManual|completePairing)|plugin\.(connect|signIn|claimState))$/

/** Rule 1, for every teammate, before their tier's own rules: an account-wide agent method is refused,
 *  and a shared-agent-only one that names another agent. */
export function teammateAgentRefusal(
  context: RpcContext,
  scope: BotShareCallerScope,
  methodName: string,
  params: unknown
): BotShareRefusal | null {
  if (
    CONNECTS_CHAT_APP.test(methodName) &&
    onlyOwnerConnects(context.runtime.parts.bots.records.shareRoles, scope)
  ) {
    return 'owner_connects'
  }
  return TEAMMATE_ACCOUNT_WIDE.has(methodName) ||
    namesAnotherAgent(context, scope, methodName, params)
    ? 'method_not_found'
    : null
}

const NamedChats = lazyZodSchema(() =>
  z.looseObject({
    sessionId: z.string().optional(),
    envelope: z.looseObject({ sessionId: z.string() }).optional(),
    party: z.string().optional()
  })
)

const NamedMessages = lazyZodSchema(() =>
  z.looseObject({
    messageId: z.string().optional(),
    batch: z.looseObject({ messageIds: z.array(z.string()) }).optional()
  })
)

const NamedItem = lazyZodSchema(() => z.looseObject({ item: z.string() }))

/** Every chat a call names; one named in a way this can't read counts as no chat of the agent's. */
function chatsNamed(params: unknown): string[] {
  const named = NamedChats.safeParse(params)
  if (!named.success) {
    return ['']
  }
  const { sessionId, envelope, party } = named.data
  return [
    sessionId,
    envelope?.sessionId,
    party === undefined ? undefined : (parseOrcaSessionAddress(party) ?? '')
  ].filter((id) => id !== undefined)
}

/** On a Member's own chats only: an Admin does these to anybody's. */
const MEMBERS_OWN_CHAT: ReadonlySet<string> = new Set([
  'agentSession.conversationCommand',
  'agentSession.rename',
  'agentSession.delete',
  'agentSession.rewind',
  'agentSession.setOption',
  'agentSession.setTargetSelection'
])

/** The same, but for their own messages still waiting in a chat shared with them. */
const MEMBERS_OWN_MESSAGE: ReadonlySet<string> = new Set([
  'agentSession.queuedMessageUpdate',
  'agentSession.queuedMessageEditHold',
  'agentSession.queuedMessageMove',
  'agentSession.queuedMessageSend',
  'agentSession.queuedMessagesSendAll',
  'agentSession.queuedMessageDelete',
  'agentSession.queuedMessagesResume'
])

/** Not for a teammate who only chats, so their `share` refuses them; a Member's are kept to the Home. */
const MEMBERS_FOLDER_READS: ReadonlySet<string> = new Set([
  'files.listAll',
  'files.listMarkdownDocuments',
  'files.pathsExist',
  'files.search'
])

const MemberParams = lazyZodSchema(() =>
  z.looseObject({
    key: z.unknown().optional(),
    restoreFiles: z.unknown().optional(),
    person: z.unknown().optional(),
    targetSelection: z
      .looseObject({
        agent: z.unknown().optional(),
        options: z.record(z.string(), z.string()).optional(),
        permissionMode: z.unknown().optional()
      })
      .nullish()
  })
)

/** Whether a message's pick is what its chat is set to anyway: every send names an agent. Never for a
 *  chat they don't see, so the answer tells nothing of it. */
function picksWhatChatHas(
  context: RpcContext,
  scope: BotShareCallerScope,
  pick: { agent?: unknown; options?: Record<string, string> },
  chats: readonly string[]
): boolean {
  const store = getStructuredAgentSessionHost()?.deps.store
  return chats.every((sessionId) => {
    if (!botShareReachesSession(context.runtime, scope, sessionId)) {
      return false
    }
    const record = store?.getRecord(sessionId)
    const has = record?.stagedTargetSelection ?? { agent: record?.provider, options: undefined }
    return (
      Boolean(record) &&
      pick.agent === has.agent &&
      isDeepStrictEqual(pick.options ?? {}, has.options ?? {})
    )
  })
}

/** Why a Member may not make this marked call, by what it names; the chats and Home come after. */
function onlyAnAdminMay(
  context: RpcContext,
  scope: BotShareCallerScope,
  { method: { name }, params }: Admitted,
  chats: readonly string[]
): boolean {
  const named = MemberParams.safeParse(params ?? {}).data
  if (!named) {
    return true
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: parsed with the method's own schema, whose rule fields these are.
  if (isAutomationWrite(name) && savesWhatMembersMayNot(params as SavedAutomationFields)) {
    return true
  }
  // Somebody else's tabs; in a list of chats or items, `person` only narrows what they may see.
  if (named.person !== undefined && !name.startsWith('bots.')) {
    return true
  }
  // The talk is theirs to take back or steer, never the files it changed or what it may do unasked.
  const pick = named.targetSelection
  if (
    named.restoreFiles === true ||
    named.key === AGENT_CHAT_PERMISSION_MODE_OPTION_ID ||
    pick?.permissionMode !== undefined
  ) {
    return true
  }
  const changesPick =
    pick && !(name === 'agentSession.send' && picksWhatChatHas(context, scope, pick, chats))
  return (MEMBERS_OWN_CHAT.has(name) || Boolean(changesPick)) && !ownsChats(context, scope, chats)
}

function ownsChats(
  context: RpcContext,
  scope: BotShareCallerScope,
  chats: readonly string[]
): boolean {
  const caller = actingShareScopeOf(scope)
  return (
    caller !== null &&
    chats.every((sessionId) => isWorkOf(workPersonOfSession(context.runtime, sessionId), caller))
  )
}

/** Whether the waiting messages a call names, or for a resume all it would send, are the caller's, in a
 *  chat they see. */
async function areOwnWaitingMessages(
  context: RpcContext,
  scope: BotShareCallerScope,
  chats: readonly string[],
  { method, params }: Admitted
): Promise<boolean> {
  const resumes = method.name === 'agentSession.queuedMessagesResume'
  const { messageId, batch } = NamedMessages.safeParse(params).data ?? {}
  const messageIds = [...(messageId ? [messageId] : []), ...(batch?.messageIds ?? [])]
  const [sessionId] = chats
  const host = getStructuredAgentSessionHost()
  if (
    (messageIds.length === 0 && !resumes) ||
    !sessionId ||
    !host ||
    !botShareReachesSession(context.runtime, scope, sessionId)
  ) {
    return false
  }
  const { journal } = await host.conversation(sessionId)
  const messages = resumes
    ? await unsettledQueuedMessages(journal)
    : await Promise.all(messageIds.map((id) => journal.queuedMessages.get(id)))
  return messages.every((message) => {
    const typedBy = message?.body.typedBy
    return typedBy?.by === 'device' && typedBy.accountId === scope.accountId
  })
}

async function namesItemOf(context: RpcContext, botId: string, params: unknown): Promise<boolean> {
  const { item } = NamedItem.safeParse(params).data ?? {}
  return (
    item !== undefined &&
    (await resolveItem(context.runtime.parts.bots.botItems.store(), item)).ownerBotId === botId
  )
}

/** A Member's call, past its mark, runs held to the agent's own chats and Home, where a full
 *  teammate's runs as the owner's: by the method's `share` rule, else by the chat and workspace it
 *  names, and one that names neither is refused. */
async function holdMemberCall(
  context: RpcContext,
  scope: BotShareCallerScope,
  { method, params }: Admitted
): Promise<{ params: unknown } | { refusal: BotShareRefusal }> {
  const chats = chatsNamed(params)
  if (chats.length > 0) {
    // What a chat is set to, whose it is after a /clear and what waits in it: its host knows, and opens lazily.
    await context.runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  }
  if (
    onlyAnAdminMay(context, scope, { method, params }, chats) ||
    (MEMBERS_OWN_MESSAGE.has(method.name) &&
      !ownsChats(context, scope, chats) &&
      !(await areOwnWaitingMessages(context, scope, chats, { method, params })))
  ) {
    return { refusal: 'member_refused' }
  }
  const share = MEMBERS_FOLDER_READS.has(method.name) ? SHARE_BY_BOT_FOLDER : method.share
  // A chat's method may name the agent's Home or an item instead, before there is a chat.
  const beforeChat = share !== 'not-shared' && share.kind === 'chat' && chats.length === 0
  if (share !== 'not-shared' && !beforeChat) {
    return admitBotShareCall(context.runtime, scope, share, params)
  }
  if (teammateMethodClass(method.name) !== 'scoped') {
    return { params }
  }
  if (beforeChat && (await namesItemOf(context, scope.botId, params))) {
    return { params }
  }
  const named = namedWorktree(params)
  const home = context.runtime.parts.bots.records.list().find((bot) => bot.id === scope.botId)
  if (
    named === 'new' ||
    (named !== 'none' && !(home && namesHome(named.worktree, home.folderWorkspaceId)))
  ) {
    return { refusal: 'member_refused' }
  }
  for (const sessionId of chats) {
    const chat = { kind: 'chat' as const, sessionId: () => sessionId }
    const refusal = await refuseBotShareCall(context.runtime, scope, chat, params)
    if (refusal) {
      return { refusal }
    }
  }
  return named === 'none' && chats.length === 0 ? { refusal: 'member_refused' } : { params }
}

type Held = { params: unknown } | { refusal: BotShareRefusal }

type HeldRead = (context: RpcContext, scope: BotShareCallerScope, params: unknown) => Promise<Held>

/** Reads held to what a teammate sees of the shared agent, with full access too. */
const AGENT_READS: ReadonlyMap<string, HeldRead> = new Map([
  // The workers of a chat they see.
  [
    'orchestration.sessionWorkers',
    async ({ runtime }, scope, params) => {
      const sessionId = () => SessionWorkersParams.safeParse(params).data?.session
      const refusal = await refuseBotShareCall(runtime, scope, { kind: 'chat', sessionId }, params)
      return refusal ? { refusal } : { params }
    }
  ]
] satisfies [string, HeldRead][])

/** A teammate's call, either tier. */
export async function admitTeammateCall<A extends Admitted>(
  context: RpcContext,
  scope: BotShareCallerScope,
  call: A
): Promise<A | { refusal: BotShareRefusal }> {
  const heldRead = AGENT_READS.get(call.method.name)?.(context, scope, call.params)
  const held = await (heldRead ?? (scope.member ? holdMemberCall(context, scope, call) : call))
  if ('refusal' in held) {
    return held
  }
  const admitted = { ...call, params: held.params }
  const { method, params } = admitted
  if (!scope.workspaceTier) {
    const answer = await admitBotShareCall(context.runtime, scope, method.share, params)
    return 'refusal' in answer ? answer : { ...admitted, params: answer.params }
  }
  // The shared agent itself, its views, their automations and the caller's own connection: as for any
  // teammate.
  if (
    method.share !== 'not-shared' &&
    ['bot', 'scoped', 'self', 'automation'].includes(method.share.kind)
  ) {
    const answer = await admitBotShareCall(context.runtime, scope, method.share, params)
    return 'refusal' in answer
      ? answer
      : { ...admitted, method: withWireWorkspaces(method), params: answer.params }
  }
  const kind = teammateMethodClass(method.name)
  if (kind === 'refused' || (await writesHostTabsInOwnHome(context, scope, method.name, params))) {
    return { refusal: 'method_not_found' }
  }
  const listed = kind === 'filtered' ? withTeammateLists(method) : withTeammateForwards(method)
  return { ...admitted, method: withWireWorkspaces(listed) }
}
