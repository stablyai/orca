// Validation and persistence for bot chat parent-child relationships (`parentChatId`).
import type { Bot } from '../../shared/bot-types'
import {
  isOrcaSessionId,
  parseOrcaSessionAddress,
  type OrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { BOT_CHAT_ID_PREFIX } from '../../shared/bots/bot-chat-row'
import { botHomeRoots } from '../../shared/bots/bot-home-of'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { wouldCreateBotChatParentCycle } from '../../shared/bots/bot-chat-hierarchy'
import { quotePosixDoubleQuotedUnlessPlain } from '../../shared/shell/launch/shell-argument-quoting'
import { createCanonicalOrcaSessionResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../runtime/agent-session/installation/structured-agent-session-host-refusal'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { InvalidArgumentError } from '../runtime/rpc/core'
import {
  isBotBackgroundRun,
  type BotBackgroundRuns
} from './automations/bot-background-run-records'

/** Keyword for `--parent self` on `orchestration send --chat new` and `bot chats set-parent`. */
export const BOT_CHAT_PARENT_SELF = 'self'

/** Strips an optional `chat:` prefix and parses an `orca_session_id:` address if given. */
export function parseBotChatIdInput(raw: string): OrcaSessionId | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }
  const bare = trimmed.startsWith(BOT_CHAT_ID_PREFIX)
    ? trimmed.slice(BOT_CHAT_ID_PREFIX.length)
    : trimmed
  const parsed = parseOrcaSessionAddress(bare) ?? bare
  return isOrcaSessionId(parsed) ? parsed : null
}

/** Verifies `rawChatId` names an existing, non-background chat belonging to `bot`, returning its
 *  canonical `/clear` root session id (or throwing InvalidArgumentError). */
function resolveBotOwnedChatRoot(
  store: AgentSessionRecordReader | null,
  lookAround: BotBackgroundRuns | undefined,
  bot: Pick<Bot, 'id' | 'name' | 'folderWorkspaceId'>,
  rawChatId: string,
  role: 'chat' | 'parent'
): string {
  const parsed = parseBotChatIdInput(rawChatId)
  if (!store || !parsed) {
    throw new InvalidArgumentError(
      `${bot.name} has no ${role === 'parent' ? 'parent ' : ''}chat ${rawChatId}. \`orca bot chats --bot ${quotePosixDoubleQuotedUnlessPlain(bot.name)} --all\` lists them.`
    )
  }
  const record = store.getRecord(parsed)
  if (
    !record ||
    !botOfHomeWorkspace([bot], record.location.workspaceId) ||
    (lookAround ? isBotBackgroundRun(lookAround, record) : false)
  ) {
    throw new InvalidArgumentError(
      `${bot.name} has no ${role === 'parent' ? 'parent ' : ''}chat ${rawChatId}. Parent and child chats must belong to the same bot.`
    )
  }
  const root = createCanonicalOrcaSessionResolver(store)
  return isOrcaSessionId(record.sessionId) ? root(record.sessionId) : root(parsed)
}

/** Resolves `--parent <chatId|self>` for `orchestration send --to bot:<name> --chat new`. */
export async function resolveBotChatParentForNewChat(
  runtime: Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost'> & {
    lookAround?: BotBackgroundRuns
  },
  bot: Pick<Bot, 'id' | 'name' | 'folderWorkspaceId'>,
  rawParent: string,
  callerSessionId: string | null | undefined
): Promise<string> {
  await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
    runtime.ensureStructuredAgentSessionHost()
  ).catch(() => undefined)
  const store = readAgentSessionRecordStore()
  const trimmed = rawParent.trim()
  if (trimmed === BOT_CHAT_PARENT_SELF) {
    if (!callerSessionId) {
      throw new InvalidArgumentError(
        '--parent self requires running from a chat of the target bot.'
      )
    }
    return resolveBotOwnedChatRoot(store, runtime.lookAround, bot, callerSessionId, 'parent')
  }
  return resolveBotOwnedChatRoot(store, runtime.lookAround, bot, trimmed, 'parent')
}

export type BotChatSetParentResult = {
  bot: string
  chatId: string
  parentChatId: string | null
}

/** Sets or clears a bot chat's parent chat with self, cross-bot, Home Chat, and cycle guards. */
export async function setBotChatParentOnRequest(
  runtime: Pick<
    OrcaRuntimeService,
    'ensureStructuredAgentSessionHost' | 'getOrchestrationDb' | 'notifyBotsChanged'
  > & { lookAround?: BotBackgroundRuns },
  bot: Pick<Bot, 'id' | 'name' | 'folderWorkspaceId' | 'chatSessionId' | 'shares'>,
  rawChatId: string,
  rawParentChatId: string | null
): Promise<BotChatSetParentResult> {
  await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
    runtime.ensureStructuredAgentSessionHost()
  ).catch(() => undefined)
  const store = readAgentSessionRecordStore()
  const chatId = resolveBotOwnedChatRoot(store, runtime.lookAround, bot, rawChatId, 'chat')
  const db = runtime.getOrchestrationDb()

  if (rawParentChatId === null) {
    db.botChatParents.setBotChatParent(bot.id, chatId, null)
    runtime.notifyBotsChanged({ botIds: [bot.id], kinds: ['chats'] })
    return { bot: bot.name, chatId, parentChatId: null }
  }

  const root = store ? createCanonicalOrcaSessionResolver(store) : (id: string) => id
  const homeRoots = botHomeRoots(bot, (id) => (isOrcaSessionId(id) ? root(id) : id))
  if (homeRoots.has(chatId)) {
    throw new InvalidArgumentError(
      'Home Chat stays at the top level and cannot be nested under another chat.'
    )
  }

  const parentChatId = resolveBotOwnedChatRoot(
    store,
    runtime.lookAround,
    bot,
    rawParentChatId,
    'parent'
  )
  if (parentChatId === chatId) {
    throw new InvalidArgumentError('A chat cannot be set as its own parent.')
  }

  const existingParents = db.botChatParents.listBotChatParentsForBot(bot.id)
  if (wouldCreateBotChatParentCycle(chatId, parentChatId, existingParents)) {
    throw new InvalidArgumentError('Cannot set parent chat: this would create a cycle.')
  }

  db.botChatParents.setBotChatParent(bot.id, chatId, parentChatId)
  runtime.notifyBotsChanged({ botIds: [bot.id], kinds: ['chats'] })
  return { bot: bot.name, chatId, parentChatId }
}
