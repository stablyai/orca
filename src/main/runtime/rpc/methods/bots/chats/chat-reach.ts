// Whether one of a bot's chats takes mail, is confirmed closed, or is unavailable/unverifiable.
import type { Bot } from '#shared/bot-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { isProjectOwnedBot } from '#shared/bots/workspaces/project-bot'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { createCanonicalOrcaSessionResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { structuredSessionMailReach } from '../../../../orchestration/mailbox/routing/structured-session-mail-address'
import { isBotBackgroundRun } from '../../../../../bots/automations/bot-background-run-records'
import { isWorkspaceOwnedByProjectBot } from '../../../../../bots/workspaces/bot-project-session-context'
import { isWorkerSession } from '../../../../../bots/chats/bot-session-instructions'
import type { RuntimeBotsPart } from '../../../../agent-session/runtime-bots-part'
import type { RuntimeOrchestrationPart } from '../../../../orchestration/runtime-orchestration-part'
import type { ChatHostRuntime } from '../../../../session-tabs/chat/structured-chat-host-contract'

/** What reading a bot's chats needs; the chat host is started first. */
export type BotChatReadRuntime = {
  parts: {
    bots: Pick<RuntimeBotsPart, 'lookAround'> & Partial<Pick<RuntimeBotsPart, 'botGroupHomeIds'>>
    orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
    host?: { store?: Parameters<typeof isWorkspaceOwnedByProjectBot>[2] }
  }
} & ChatHostRuntime

type ReachRuntime = {
  parts: {
    bots: Pick<RuntimeBotsPart, 'lookAround'> & Partial<Pick<RuntimeBotsPart, 'botGroupHomeIds'>>
    orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
    host?: { store?: Parameters<typeof isWorkspaceOwnedByProjectBot>[2] }
  }
}

type ReachBot = Pick<Bot, 'folderWorkspaceId'> &
  Partial<Pick<Bot, 'id' | 'projectId' | 'projectOwned' | 'hostId'>>

function botOwnsChatLocation(
  runtime: ReachRuntime,
  bot: ReachBot,
  record: {
    sessionId: string
    location: { workspaceId: string; executionHostId?: ExecutionHostId }
  }
): boolean {
  if (botOfHomeWorkspace([bot], record.location.workspaceId)) {
    return true
  }
  if (!bot.id || !bot.hostId || !isProjectOwnedBot(bot)) {
    return false
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  if (isWorkerSession(record.sessionId, () => db)) {
    return false
  }
  return isWorkspaceOwnedByProjectBot(
    {
      id: bot.id,
      folderWorkspaceId: bot.folderWorkspaceId,
      projectId: bot.projectId,
      projectOwned: bot.projectOwned,
      hostId: bot.hostId
    },
    record.location,
    runtime.parts.host?.store,
    runtime.parts.bots.botGroupHomeIds?.()
  )
}

export type BotChatMailReach =
  | { kind: 'reachable'; title: string | null; sessionId: string }
  | { kind: 'closed' }
  | { kind: 'unavailable' }

/** Whether one of a bot's chats takes mail, is confirmed closed, or is unavailable/unverifiable. */
export async function botChatMailReach(
  runtime: BotChatReadRuntime,
  bot: ReachBot & Partial<Pick<Bot, 'chatSessionId' | 'shares'>>,
  id: string
): Promise<BotChatMailReach> {
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  return botChatMailReachNow(runtime, bot, id)
}

/** Discriminated reach check for a named chat: distinguishes confirmed closure from transient
 *  unverifiable lineage, other-host, or missing store/record. */
export function botChatMailReachNow(
  runtime: ReachRuntime,
  bot: ReachBot,
  id: string
): BotChatMailReach {
  const store = readAgentSessionRecordStore()
  const record = store?.getRecord(id)
  if (!store || !record || !isOrcaSessionId(id)) {
    return { kind: 'unavailable' }
  }
  const reach = structuredSessionMailReach(
    store,
    record,
    runtime.parts.orchestration.getOrchestrationDb()
  )
  const root = createCanonicalOrcaSessionResolver(store)
  if (reach.kind === 'ended') {
    // Whichever session of the chat was named: a /clear successor's id closes with its chat too.
    return botOwnsChatLocation(runtime, bot, record) &&
      !isBotBackgroundRun(runtime.parts.bots.lookAround, record)
      ? { kind: 'closed' }
      : { kind: 'unavailable' }
  }
  if (reach.kind !== 'reachable') {
    return { kind: 'unavailable' }
  }
  const live = reach.session
  if (
    !isOrcaSessionId(live.sessionId) ||
    root(live.sessionId) !== id ||
    !botOwnsChatLocation(runtime, bot, live) ||
    isBotBackgroundRun(runtime.parts.bots.lookAround, live)
  ) {
    return { kind: 'unavailable' }
  }
  return { kind: 'reachable', title: live.conversationName ?? null, sessionId: live.sessionId }
}

/** One of a bot's chats that takes mail, by the id `orca bot chats` prints, with the session running
 *  it now (a /clear moves it on); null when the bot has no such chat or it was closed. */
export async function botChatTakingMail(
  runtime: BotChatReadRuntime,
  bot: ReachBot & Partial<Pick<Bot, 'chatSessionId' | 'shares'>>,
  id: string
): Promise<{ title: string | null; sessionId: string } | null> {
  const reach = await botChatMailReach(runtime, bot, id)
  return reach.kind === 'reachable' ? { title: reach.title, sessionId: reach.sessionId } : null
}

/** Resolves one of a bot's chats for `bots.chats.open`, including closed chats so they can be reopened. */
export async function botChatForOpen(
  runtime: BotChatReadRuntime,
  bot: ReachBot & Partial<Pick<Bot, 'chatSessionId' | 'shares'>>,
  id: string
): Promise<{ title: string | null; sessionId: string } | null> {
  const reach = await botChatMailReach(runtime, bot, id)
  if (reach.kind === 'reachable') {
    return { title: reach.title, sessionId: reach.sessionId }
  }
  if (reach.kind !== 'closed') {
    return null
  }
  const store = readAgentSessionRecordStore()
  if (!store || !isOrcaSessionId(id)) {
    return null
  }
  const resolved = resolveLineageRunningSession(store, id)
  if (resolved.kind !== 'here') {
    return null
  }
  const live = resolved.record
  if (
    !isOrcaSessionId(live.sessionId) ||
    !botOwnsChatLocation(runtime, bot, live) ||
    isBotBackgroundRun(runtime.parts.bots.lookAround, live)
  ) {
    return null
  }
  return { title: live.conversationName ?? null, sessionId: live.sessionId }
}

/** Recheck the named chat after an awaited attachment claim, before committing its mail. */
export function botChatTakingMailNow(
  runtime: ReachRuntime,
  bot: ReachBot,
  id: string
): { title: string | null; sessionId: string } | null {
  const reach = botChatMailReachNow(runtime, bot, id)
  return reach.kind === 'reachable' ? { title: reach.title, sessionId: reach.sessionId } : null
}
