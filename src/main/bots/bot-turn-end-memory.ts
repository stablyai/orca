// A bot chat's turn end: tags MEMORY.md's new lines, receipts the turn's own committed writes, and
// records what of SOUL.md, MEMORY.md and memory/ the chat's next turn already knows.
import { join } from 'node:path'
import type {
  AgentJournalPlainStatusItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  type BotMemoryChange,
  botMemoryChange,
  isEmptyBotMemoryChange,
  onlyBotMemoryFactsChanged
} from '../../shared/bot-memory-lines'
import type { TurnEndedRows } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import {
  type BotMemoryTopics,
  botMemoryTopicsKey,
  botMemoryKnown,
  botTurnFingerprint as fingerprint
} from './bot-turn-memory-update'
import type { BotTurnGiven as Given } from './bot-turn-given'
import { writesHomeFile, wroteMemoryFacts } from './bot-turn-source'
import { besideTurn, type BotChatJournal, turnOpenedAt, turnRows } from './bot-turn-rows'
import type { BotHomeFilesystem } from './bot-home'
import { type BotMemoryRecord, tagBotMemoryFile } from './bot-memory-record'
import { readdGuard, turnEndKeepOut } from './bot-memory-readd-guard'
import { writeBotTurnMemoryReceipt } from './bot-turn-memory-receipt'

export type BotTurnEndMemory = {
  fs: Pick<BotHomeFilesystem, 'readText' | 'replaceText' | 'writeText'> &
    Partial<Pick<BotHomeFilesystem, 'listNames' | 'statFile' | 'makeDirectory'>>
  chats: BotChatJournal
  record: Pick<
    BotMemoryRecord,
    'started' | 'version' | 'changedBesides' | 'removedSince' | 'after' | 'noted' | 'history'
  >
  /** Per session, what the chat's agent was given. */
  given: ReadonlyMap<string, Given>
  update: (sessionId: string, fields: Partial<Omit<Given, 'botId' | 'folder'>>) => void
  readTopics: (folder: string) => Promise<BotMemoryTopics>
}

// An empty id keeps the source and Undo without naming an unproven writer.
async function memoryWriter(
  chats: BotChatJournal,
  peers: string[],
  sessionId: string,
  ended: readonly AgentJournalRenderItem[],
  folder: string,
  change: BotMemoryChange
): Promise<string> {
  if (peers.length === 0) {
    return sessionId
  }
  if (peers.length !== 1) {
    return ''
  }
  const peer = peers[0]!
  const rows = await chats.latestTurn(peer).catch(() => [])
  const latest = rows.findLast((item) => item.body.kind === 'turn')
  if (latest?.body.kind !== 'turn') {
    return ''
  }
  const ownWrite = wroteMemoryFacts(ended, folder, change)
  const peerWrite =
    latest.body.state === 'running' &&
    wroteMemoryFacts(
      rows.filter((item) =>
        item.turnScope
          ? item.turnScope.kind === 'turn' && item.turnScope.turnItemId === latest.itemId
          : item.sequence > latest.sequence
      ),
      folder,
      change
    )
  if (ownWrite === peerWrite) {
    return ''
  }
  return ownWrite ? sessionId : peer
}

// The bot's own SOUL.md or MEMORY.md edit is what its next turn already knows; any other change
// stays unrecorded so the next turn sends it. A MEMORY.md change made during the turn is the
// bot's own, however it wrote it, unless Orca saw another writer: a record change (another
// chat's turn end, Settings, Forget, Undo, tidy-up) or an overlapping turn without a matching edit.
// One made before the turn started is never its own. SOUL.md, which has no record, counts only
// the turn's edit rows.
/** The turn end's work, for the chat's next read to wait on; null when the session isn't a bot's. */
export function endBotTurnMemory(
  { fs, chats, record, given, update, readTopics }: BotTurnEndMemory,
  sessionId: string,
  turnId: string,
  readItems: (since: number | null) => Promise<TurnEndedRows>,
  writeNote?: (clientMessageId: string, body: AgentJournalPlainStatusItem) => Promise<void>
): Promise<unknown> | null {
  const entry = given.get(sessionId)
  if (!entry) {
    return null
  }
  const { memoryAtStart, topicsAtStart, receiptAtStart } = entry
  update(sessionId, { memoryAtStart: null, topicsAtStart: null, receiptAtStart: null })
  return record
    .after(entry.botId, async (recorded) => {
      const soul = await fs.readText(join(entry.folder, 'SOUL.md'))
      const since = given.get(sessionId)?.scannedThrough ?? entry.scannedThrough
      const journal = await readItems(since)
      const { items } = journal
      const turn = since === null ? items : items.filter((item) => item.sequence > since)
      // The other conversations, read only when this end can take a fact into the shared
      // baseline: their outside turns may have written it.
      const own = { sessionId, scannedThrough: since, turn }
      const { label, alone, alongside } = besideTurn(own, turnOpenedAt(items, turnId), chats, () =>
        [...given]
          .filter(([id, other]) => id !== sessionId && other.botId === entry.botId)
          .map(([id, other]) => ({ sessionId: id, scannedThrough: other.scannedThrough }))
      )
      const ended = turnRows(journal, turnId, turn)
      const edited = ended.some(({ body }) => body.kind === 'tool-call' || body.kind === 'diff')
      const topics = edited ? await readTopics(entry.folder) : new Map()
      // memory/ by the MEMORY.md rule, with no record: the turn's own when it ran alone, from
      // the files the agent had at its start.
      const hadTopics = given.get(sessionId)?.topics
      if (edited && hadTopics && botMemoryTopicsKey(hadTopics) === topicsAtStart) {
        if (botMemoryTopicsKey(topics) !== topicsAtStart && (await alone())) {
          update(sessionId, { topics })
        }
      }
      // Not known yet: everything in the file is new.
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
      // Before the record knew the file, nothing it holds is this turn's; an empty change
      // writes no history row, so its source is never read.
      const change = recorded === null ? null : botMemoryChange(recorded, tagged.text)
      const by = !change || isEmptyBotMemoryChange(change) ? null : await label()
      // Read through the head: an empty window (a refused send's end names no turn row) must
      // not leave the mark at 0, which would make the next end's window the whole chat.
      const scanned = journal.head ?? items.reduce((max, item) => Math.max(max, item.sequence), 0)
      const botWrote = (name: 'SOUL.md' | 'MEMORY.md'): boolean =>
        since !== null && turn.some((item) => writesHomeFile(item.body, name))
      const memory = fingerprint(tagged.text)
      // Only a file the turn changed has anything to take; an unchanged one is already had.
      const changed =
        memoryAtStart !== null &&
        memory !== memoryAtStart &&
        // Not when facts were put back or kept out: its next turn is sent them.
        isEmptyBotMemoryChange(tagged.kept) &&
        edited
      const writer =
        change && !isEmptyBotMemoryChange(change)
          ? await memoryWriter(chats, await alongside(), sessionId, ended, entry.folder, change)
          : sessionId
      const start = receiptAtStart?.memory ?? ''
      const knownWrite =
        changed &&
        ((await alone()) ||
          (writer === sessionId &&
            receiptAtStart !== null &&
            onlyBotMemoryFactsChanged(start, tagged.text) &&
            wroteMemoryFacts(ended, entry.folder, botMemoryChange(start, tagged.text))))
      const now = given.get(sessionId) ?? entry
      const ownMemory =
        knownWrite &&
        now.memory !== null &&
        // The file at the turn's start was what the agent had.
        memoryAtStart === now.memory &&
        // This chat's own record changes (its Forget, its turn ends) are not another writer's.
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
        record.noted(entry.botId, { kind: 'chat', sessionId: writer, source: by }, change)
      }
      record.noted(entry.botId, { kind: 'kept', sessionId }, tagged.kept)
      return { text: tagged.text, writer }
    })
    .catch(() => {})
}
