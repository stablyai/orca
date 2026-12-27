// `bots.asks`: the calling bot's newest asks across its chats, each with whether it was answered,
// answered but not delivered, or cancelled and why.
import type { Bot } from '../../../../../../shared/bot-types'
import type { BotAskRow } from '../../../../../../shared/bots/needs-you/bot-ask-row'
import { botOfHomeWorkspace } from '../../../../../../shared/bots/workspaces/bot-homes'
import { BotAsks } from '../../../../../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import {
  isBotBackgroundRun,
  type BotBackgroundRuns
} from '../../../../../bots/automations/bot-background-run-records'
import { requireStructuredHost } from '../../../../../bots/hosts/bot-structured-host'
import { BOT_TOKEN_ENDED, botOfToken } from '../../../../../bots/access/bot-of-caller'
import { journalSqlReads } from '../../../../../native-chat/agent-session-journal/journal-sql-reads'
import { createCanonicalOrcaSessionResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  conversationRecordReader,
  type AgentSessionRecordReader
} from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { defineMethod, InvalidArgumentError, notShared } from '../../../core'
import type { JournalSqlDatabase } from '../../../../../native-chat/agent-session-journal/database/journal-sql-database'
import type { JournalSqlReaderPool } from '../../../../../native-chat/agent-session-journal/journal-sql-reader-pool'

const BOT_ASKS_LIMIT = 20

/** Every conversation in the bot's home, /clear predecessors included, read from the saved journal
 *  without opening it; a chat not yet converted to SQL has no readable asks. */
export async function readBotAsks(
  store: AgentSessionRecordReader,
  journal: Pick<JournalSqlDatabase, 'sessionEpoch'> & {
    readers: Pick<JournalSqlReaderPool, 'point'>
  },
  backgroundRuns: BotBackgroundRuns,
  bot: Pick<Bot, 'folderWorkspaceId'>
): Promise<BotAskRow[]> {
  const root = createCanonicalOrcaSessionResolver(store)
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const sessions = (store.listRecordsInWorkspace?.(home) ?? store.listRecords()).flatMap((record) =>
    isOrcaSessionId(record.sessionId) &&
    botOfHomeWorkspace([bot], record.location.workspaceId) &&
    !isBotBackgroundRun(backgroundRuns, record)
      ? [record.sessionId]
      : []
  )
  // One chat at a time, so a bot with many chats never fills the readers that serve chat history.
  const asks: BotAskRow[] = []
  for (const sessionId of sessions) {
    if ((await journal.sessionEpoch(sessionId)) !== null) {
      const chatId = root(sessionId)
      for (const ask of await journalSqlReads(journal.readers, sessionId).botAsks(BOT_ASKS_LIMIT)) {
        asks.push({ ...ask, chatId })
      }
    }
  }
  return asks.sort((a, b) => b.at - a.at).slice(0, BOT_ASKS_LIMIT)
}

export const BOT_ASKS_METHOD = defineMethod({
  name: 'bots.asks',
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotAsks,
  handler: async (params, { runtime, pairedDeviceId }) => {
    runtime.bots.assertEnabled()
    // The token Orca handed the bot's run names it; a session id is the caller's to choose.
    const caller = botOfToken(runtime, params.botToken, pairedDeviceId)
    if (caller.kind === 'ended') {
      throw new InvalidArgumentError(BOT_TOKEN_ENDED)
    }
    if (caller.kind !== 'bot') {
      throw new InvalidArgumentError("Run this from the bot's chat; a bot lists only its own asks.")
    }
    const { bot } = caller
    const host = await requireStructuredHost(runtime)
    return {
      bot: bot.name,
      asks: await readBotAsks(
        conversationRecordReader(host.deps.store),
        host.deps.journalDatabase,
        runtime.lookAround,
        bot
      )
    }
  }
})
