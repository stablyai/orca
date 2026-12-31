// Whose Home a Google or Composio setup's cards and turns land in: the person who started it, or the
// Home whose agent asked for it, stamped when it starts and kept across restarts. Every setup card
// and turn finds its chat here; with none known, it posts nowhere rather than in someone else's.
import {
  botHome,
  botHomeOfSession,
  sameBotHome,
  type BotHomeOf
} from '../../../../../../shared/bots/chats/bot-home-of'
import { actingTeammateOf } from '../../../../../bots/team-share/bot-share-chats'
import { botHomeOfChat } from '../../../../../bots/access/bot-conversation-acts-for'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { runtimeBotChats } from '../../../../../bots/chats/bot-chat-session'
import type { ComposioSetupChat } from '../../../../../composio/composio-setup'
import { composioSetupHomes } from '../../../../../composio/composio-setup-homes'
import { googleSetupRuns } from '../../../../../google/google-setup-runs'
import { isAgentRpcCaller } from '../../../callers/rpc-caller-identity'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { RuntimeBotsPart } from '../../../../agent-session/runtime-bots-part'
import { InvalidArgumentError, type RpcContext } from '../../../core'

export type SetupKind = 'google' | 'composio'

export const SETUP_HOME_UNKNOWN =
  'Orca doesn’t know whose chat this setup is in. Start it again from Connectors.'
export const OUTSIDE_AGENT_CHAT = "Run this from the agent's chat."
export const SETUP_HOME_NOT_YOURS =
  'This agent’s setup is running in someone else’s Home. Start it again once it’s done.'

/** The Home the setup was stamped with; null until someone starts it. */
export function setupHomeOf(kind: SetupKind, botId: string): BotHomeOf | null {
  return kind === 'google'
    ? (googleSetupRuns().get(botId)?.home ?? null)
    : composioSetupHomes().get(botId)
}

/** Setup state is read from its file once off the event loop before the first setup call needs it. */
function setupHomesRead(kind: SetupKind, botId: string): Promise<void> {
  return kind === 'composio' ? composioSetupHomes().load() : googleSetupRuns().load(botId)
}

/** That Home's chat, once opened; none when the Home isn't known. */
export function setupChatOf(
  runtime: { parts: { bots: Pick<RuntimeBotsPart, 'records'> } },
  kind: SetupKind,
  botId: string,
  home: BotHomeOf | null = setupHomeOf(kind, botId)
): string | undefined {
  const bot = home
    ? runtime.parts.bots.records.list().find((entry) => entry.id === botId)
    : undefined
  return (bot && home && botHome(bot, home)) ?? undefined
}

/** The setup's Home; refused when it isn't known, before anything changes. */
export async function requireSetupHome(kind: SetupKind, botId: string): Promise<BotHomeOf> {
  await setupHomesRead(kind, botId)
  const home = setupHomeOf(kind, botId)
  if (!home) {
    throw new InvalidArgumentError(SETUP_HOME_UNKNOWN)
  }
  return home
}

/** A turn for the agent in the setup's Home; refused when the Home isn't known. */
export async function tellSetupHome(
  runtime: OrcaRuntimeService,
  kind: SetupKind,
  botId: string,
  line: string,
  runId?: string
): Promise<{ sessionId: string }> {
  if (kind === 'google') {
    await googleSetupRuns().requireSaved(botId)
  }
  const home = await requireSetupHome(kind, botId)
  if (runId && googleSetupRuns().get(botId)?.id !== runId) {
    throw new InvalidArgumentError('This Google setup changed. Use the latest card in Home.')
  }
  return runtimeBotChats(runtime).sendToChat(botId, home, line, 'card-answer')
}

/** Whose Home a call is from: the person making it (a teammate on any view acts as themselves), or
 *  the agent's chat it ran in. Null for an agent outside its own chats. */
export function callerSetupHome(
  context: RpcContext,
  botId: string,
  callerSessionId?: string
): BotHomeOf | null {
  // First: a teammate is that teammate, whatever else their client is.
  const teammate = actingTeammateOf(context)
  if (teammate) {
    return { accountId: teammate.accountId }
  }
  if (!isAgentRpcCaller(context.caller)) {
    return 'owner'
  }
  const bot = context.runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  if (
    !bot ||
    !callerSessionId ||
    botOfSession(context.runtime.parts.bots.records, callerSessionId)?.id !== bot.id
  ) {
    return null
  }
  return (
    botHomeOfSession(bot, callerSessionId) ?? botHomeOfChat(context.runtime, bot, callerSessionId)
  )
}

/** A Composio setup starts in the caller's Home. Google's stamps its run (`callerSetupHome`). */
export async function startComposioSetupHome(
  context: RpcContext,
  botId: string,
  callerSessionId?: string
): Promise<void> {
  const home = callerSetupHome(context, botId, callerSessionId)
  if (!home) {
    throw new InvalidArgumentError(OUTSIDE_AGENT_CHAT)
  }
  await composioSetupHomes().set(botId, home)
}

/** A start on a running Google setup: only from its Home, so it never takes over someone else's.
 *  One an older build started has no Home yet, and takes this start's. */
export function joinRunningGoogleSetup(botId: string, home: BotHomeOf): void {
  const running = googleSetupRuns().get(botId)
  if (running?.state !== 'running') {
    return
  }
  if (running.home && !sameBotHome(running.home, home)) {
    throw new InvalidArgumentError(SETUP_HOME_NOT_YOURS)
  }
  googleSetupRuns().stampHome(botId, home)
}

/** A person's button on a running setup (none without `botId`): only in its Home, so its cards
 *  never move to theirs. */
export async function requireSetupCaller(
  context: RpcContext,
  kind: SetupKind,
  botId: string | undefined
): Promise<void> {
  if (!botId) {
    return
  }
  await setupHomesRead(kind, botId)
  const mine = callerSetupHome(context, botId)
  const home = setupHomeOf(kind, botId)
  if (mine && home && !sameBotHome(home, mine)) {
    throw new InvalidArgumentError(SETUP_HOME_NOT_YOURS)
  }
}

/** The Home a press on a Composio card answers in: the presser's own, made first if they have none.
 *  Null for an agent, whose press answers in the running setup's. */
export async function composioPresserHome(
  context: RpcContext,
  botId: string
): Promise<BotHomeOf | null> {
  await setupHomesRead('composio', botId)
  const home = callerSetupHome(context, botId)
  if (home && !setupChatOf(context.runtime, 'composio', botId, home)) {
    await runtimeBotChats(context.runtime).ensure(botId, home)
  }
  return home
}

/** The Composio setup's chat deps, through the same Home, or the one `in` names. */
export function composioSetupChatDeps(
  runtime: OrcaRuntimeService
): Pick<ComposioSetupChat, 'tellBot' | 'chatOf' | 'in'> {
  void composioSetupHomes().load()
  return {
    tellBot: (botId, line) => tellSetupHome(runtime, 'composio', botId, line),
    chatOf: (botId) => setupChatOf(runtime, 'composio', botId),
    in: (home) => ({
      tellBot: (botId, line) =>
        runtimeBotChats(runtime).sendToChat(botId, home, line, 'card-answer'),
      chatOf: (botId) => setupChatOf(runtime, 'composio', botId, home)
    })
  }
}
