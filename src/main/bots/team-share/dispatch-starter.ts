// Whose work a Run's worker is, stamped once as it starts (`starter_person`) and read back by every
// placement of it. Never worked out later from what is still around: the chat or terminal that
// started it may be gone by then.
import type { Bot } from '../../../shared/bot-types'
import {
  botHomeKey,
  botHomeOfActsFor,
  botHomeOpenable,
  type BotHomeOf
} from '../../../shared/bots/bot-home-of'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { isPeerCoordinatorAddress } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import type { DispatchCreator } from '../../runtime/orchestration/db/dispatch-depth'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  botHomeOfChat,
  readBotConversationActsFor,
  type BotConversationActsForSources
} from '../bot-conversation-acts-for'
import {
  botHomeTabPerson,
  tabListPerson,
  tabListTeammate,
  type NewChatTabPerson,
  type TabListRef
} from './teammate-rules'

/** The owner (`owner`), one teammate by account (`botHomeKey`: `account:<id>`), or a starter Orca
 *  cannot name (`no-one`). */
export type DispatchStarter = string

export type DispatchStarterSources = BotConversationActsForSources & {
  getStatusTabList(identity: { paneKey: string; terminalHandle?: string }): TabListRef | null
}

/** Whose work a Run a caller starts is, decided as it starts. A teammate's call is theirs. Anyone
 *  else's (the owner's devices, his CLI, a paired Orca) is the owner's, unless it comes from a chat
 *  or terminal that a teammate's stamp or own list names. A terminal Orca cannot place is no one's. */
export function dispatchStarterOf(
  sources: DispatchStarterSources,
  bots: readonly Bot[],
  creator: DispatchCreator,
  scope: RpcCallerScope | undefined
): DispatchStarter {
  if (scope?.kind === 'bot-share') {
    return botHomeKey({ accountId: scope.accountId })
  }
  // With no agent shared with anyone, every starter here is the owner.
  if (creator.kind === 'system' || !bots.some((bot) => bot.shares?.some(isAccountShare))) {
    return 'owner'
  }
  const chat = creator.orcaSessionId
  if (chat) {
    return botHomeKey(chatStarter(sources, bots, chat))
  }
  if (creator.kind === 'session') {
    return 'no-one'
  }
  if (isPeerCoordinatorAddress(creator.handle)) {
    return 'owner'
  }
  const person = terminalListPerson(sources, creator.handle, creator.paneKey)
  return person === null
    ? 'no-one'
    : person === 'owner'
      ? 'owner'
      : botHomeKey({ accountId: tabListTeammate(person).accountId })
}

/** The person of the list a starting terminal is in; null when Orca cannot place it now (an unknown
 *  handle, or a window graph still settling), which never reads as the owner's. */
function terminalListPerson(
  sources: DispatchStarterSources,
  handle: string,
  paneKey: string | undefined
): ReturnType<typeof tabListPerson> | null {
  try {
    const list = sources.getStatusTabList({ paneKey: paneKey ?? '', terminalHandle: handle })
    return list ? tabListPerson(list) : null
  } catch {
    return null
  }
}

/** Whose a starting chat is: in an agent's Home, whose Home it falls under; elsewhere, the teammate
 *  its creation stamp names (every teammate's new chat is stamped), else the owner's. */
function chatStarter(
  sources: BotConversationActsForSources,
  bots: readonly Bot[],
  sessionId: string
): BotHomeOf {
  const workspaceId =
    getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId)?.location.workspaceId
  const home = bots.find((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === workspaceId)
  if (home) {
    return botHomeOfChat(sources, home, sessionId)
  }
  const recorded = readBotConversationActsFor(sources, createChatOrcaSessionIdResolver()(sessionId))
  const teammate = recorded
    ? bots.map((bot) => botHomeOfActsFor(bot, recorded.actsFor)).find((of) => of !== 'owner')
    : undefined
  return teammate ?? 'owner'
}

/** The tab a worker a Dispatch started takes in `agent`'s Home: the starter's own list there, the
 *  owner's for his own work, and none for a starter that is no teammate of this agent's, or unknown. */
export function starterTabPerson(
  agent: Pick<Bot, 'id' | 'shares'>,
  starter: string
): NewChatTabPerson {
  if (starter === 'owner') {
    return 'owner'
  }
  const accountId = starter.startsWith('account:') ? starter.slice('account:'.length) : ''
  const of = { accountId }
  return accountId && botHomeOpenable(agent, of) ? botHomeTabPerson(agent.id, of) : 'no-one'
}

const isAccountShare = (share: { kind: string }) => share.kind === 'account'
