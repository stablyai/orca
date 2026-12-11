import { join } from 'node:path'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { botMemoryChange, isEmptyBotMemoryChange } from '../../shared/bot-memory-lines'
import {
  botMemoryTopicsKey,
  botMemoryKnown,
  botTurnFingerprint as fingerprint,
  type BotMemoryTopics
} from './bot-turn-memory-update'
import { besideTurn, ownerOpened, turnOpenedAt, turnRows } from './bot-turn-rows'
import { writesHomeFile } from './bot-turn-source'
import { tagBotMemoryFile, type BotMemoryRecord } from './bot-memory-record'
import { readdGuard, turnEndKeepOut } from './bot-memory-readd-guard'
import { writeBotTurnMemoryReceipt } from './bot-turn-memory-receipt'
import type { BotTurnGiven as Given } from './bot-turn-given'
import type { BotHomeFilesystem } from './bot-home'
import type { BotFirstRun } from './bot-turn-context-types'
import type { BotChatJournalRead } from './bot-turn-rows'

export async function processBotTurnEnded(
  fs: Pick<BotHomeFilesystem, 'readText' | 'replaceText' | 'writeText'> &
    Partial<Pick<BotHomeFilesystem, 'listNames' | 'statFile' | 'makeDirectory'>>,
  sessionId: string,
  turnId: string,
  entry: Given,
  given: Map<string, Given>,
  record: Pick<
    BotMemoryRecord,
    'started' | 'version' | 'changedBesides' | 'removedSince' | 'after' | 'noted' | 'history'
  >,
  chats: BotChatJournalRead,
  firstRun: BotFirstRun,
  update: (sessionId: string, fields: Partial<Omit<Given, 'botId' | 'folder'>>) => void,
  readTopics: (folder: string) => Promise<BotMemoryTopics>,
  readItems: (
    since: number | null
  ) => Promise<{ head: number | null; items: AgentJournalMessageItem[] }>,
  writeNote: (note: string) => void
): Promise<string | undefined> {
  const { memoryAtStart, topicsAtStart, receiptAtStart } = entry
  return await record.after(
    entry.botId,
    async (recorded) => {
      const soul = await fs.readText(join(entry.folder, 'SOUL.md'))
      const since = given.get(sessionId)?.scannedThrough ?? entry.scannedThrough
      const journal = await readItems(since)
      const { items } = journal
      const turn = since === null ? items : items.filter((item) => item.sequence > since)
      if (turn.length === 0) {
        return undefined
      }
      if (ownerOpened(journal, turnId)) {
        firstRun.ownerTurnEnded(entry.botId, sessionId)
      }
      const own = { sessionId, scannedThrough: since, turn }
      const { label, alone } = besideTurn(own, turnOpenedAt(items, turnId), chats, () =>
        [...given]
          .filter(([id, other]) => id !== sessionId && other.botId === entry.botId)
          .map(([id, other]) => ({ sessionId: id, scannedThrough: other.scannedThrough }))
      )
      const edited = turnRows(journal, turnId, turn).some(
        ({ body }) => body.kind === 'tool-call' || body.kind === 'diff'
      )
      const topics = edited ? await readTopics(entry.folder) : new Map()
      const hadTopics = given.get(sessionId)?.topics
      if (edited && hadTopics && botMemoryTopicsKey(hadTopics) === topicsAtStart) {
        if (botMemoryTopicsKey(topics) !== topicsAtStart && (await alone())) {
          update(sessionId, { topics })
        }
      }
      const before = recorded ?? ''
      const from = receiptAtStart?.version ?? entry.memoryRecord
      const guard = await readdGuard(fs, entry, record, turn)
      const keepOut = recorded === null ? undefined : turnEndKeepOut(record, entry, from, guard)
      const tagged = await tagBotMemoryFile(fs, entry.folder, before, label, keepOut)
      await writeBotTurnMemoryReceipt(
        {
          botId: entry.botId,
          sessionId,
          turnId,
          items,
          before: receiptAtStart,
          memory: tagged?.text,
          topics,
          edited
        },
        record,
        alone,
        writeNote
      )
      if (!tagged) {
        return undefined
      }
      const change = recorded === null ? null : botMemoryChange(recorded, tagged.text)
      const by = !change || isEmptyBotMemoryChange(change) ? null : await label()
      const scanned = journal.head ?? items.reduce((max, item) => Math.max(max, item.sequence), 0)
      const botWrote = (name: 'SOUL.md' | 'MEMORY.md'): boolean =>
        since !== null && turn.some((item) => writesHomeFile(item.body, name))
      const memory = fingerprint(tagged.text)
      const changed =
        memoryAtStart !== null &&
        memory !== memoryAtStart &&
        isEmptyBotMemoryChange(tagged.kept) &&
        edited
      const ranAlone = changed && (await alone())
      const now = given.get(sessionId) ?? entry
      const ownMemory =
        ranAlone &&
        now.memory !== null &&
        memoryAtStart === now.memory &&
        !record.changedBesides(entry.botId, sessionId, now.memoryRecord)
      update(sessionId, {
        scannedThrough: scanned,
        ...(botWrote('SOUL.md') ? { soul: fingerprint(soul) } : {}),
        ...(ownMemory
          ? {
              memory,
              memoryText: botMemoryKnown(now.memoryText, tagged.text),
              memoryRecord: record.version(entry.botId)
            }
          : {})
      })
      if (change) {
        record.noted(entry.botId, { kind: 'chat', sessionId, source: by }, change)
      }
      record.noted(entry.botId, { kind: 'kept', sessionId }, tagged.kept)
      return tagged.text
    },
    sessionId
  )
}
