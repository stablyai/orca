// The one place that decides which runs a bot's Chats list may fold; every client reads its answer.
import { chatIsGoing } from '../../../shared/bots/chat-tree/bot-chat-tree'
import type { BotChatHostTree } from '../../../shared/bots/chat-tree/bot-chat-tree-model'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { JournalRunOnlyChat } from '../../native-chat/agent-session-journal/chat-reads/journal-sql-run-only-chats'
import type { AgentSessionRecordReader } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { BotChatBaseBuild, BotChatInputs } from '../chat-tree/bot-chat-tree-base'

/** Each of these chats whose every message is one automation run's, with that run. */
async function readRunOnlyChats(
  sessionIds: readonly string[]
): Promise<Map<string, JournalRunOnlyChat>> {
  const readers = getStructuredAgentSessionHost()?.deps.journalDatabase.readers
  const result = await readers?.database({ kind: 'run-only-chats', sessionIds })
  return new Map(result?.kind === 'run-only-chats' ? result.chats : [])
}

/** Marks the runs known to have ended well in a chat only they wrote in; an unknown one stays unmarked.
 *  `quietRunChatIds` are those of them that had nothing to report and answered nothing since. */
export async function withFoldableRuns(
  chats: BotChatHostTree['chats'],
  { runs }: Pick<BotChatInputs, 'runs'>,
  { rootOf }: Pick<BotChatBaseBuild, 'rootOf'>,
  store: Pick<AgentSessionRecordReader, 'getRecord'> | null,
  readRunOnly = readRunOnlyChats
): Promise<{ chats: BotChatHostTree['chats']; quietRunChatIds: ReadonlySet<string> }> {
  const completed = new Map(
    runs.flatMap((run) =>
      run.status === 'completed' && run.chatSessionId ? [[rootOf(run.chatSessionId), run]] : []
    )
  )
  const endedWell = chats.filter((chat) => {
    const record = completed.has(chat.chatId) ? store?.getRecord(chat.chatId) : null
    const turn = record?.conversationCommand ? undefined : record?.lastTurn
    return (
      chat.origin === 'automation' &&
      !chatIsGoing(chat) &&
      turn?.state === 'settled' &&
      turn.outcome === 'success'
    )
  })
  const ids = endedWell.map((chat) => chat.chatId)
  const runOnly = ids.length > 0 ? await readRunOnly(ids).catch(() => null) : null
  const quietRunChatIds = new Set<string>()
  const marked = chats.map((chat) => {
    const run = completed.get(chat.chatId)
    const only = runOnly?.get(chat.chatId)
    if (!run || only?.runId !== run.id) {
      return chat
    }
    // A completed run whose own result went missing has no output either, but says so in `error`.
    if (only.singleTurn && !run.outputSnapshot && !run.error && chat.failedTotal === 0) {
      quietRunChatIds.add(chat.chatId)
    }
    return { ...chat, foldableRunOf: run.automationId }
  })
  return { chats: marked, quietRunChatIds }
}
