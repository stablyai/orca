// A bot chat's turn end: tags MEMORY.md's new lines, receipts the turn's own committed writes, and
// records what of SOUL.md, MEMORY.md and memory/ the chat's next turn already knows.
import { join } from 'node:path'
import type {
  AgentJournalPlainStatusItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../shared/agent-session/journal/agent-session-journal-producer'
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
import {
  besideTurn,
  type BotChatJournal,
  type BotTurnBeside,
  turnOpenedAt,
  turnRows
} from './bot-turn-rows'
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

/** Bound peer journal reads when many chats overlap on one bot. */
const MAX_CONCURRENT_WRITER_PEERS = 8

const hasEditRow = (rows: readonly AgentJournalRenderItem[]): boolean =>
  rows.some(({ body }) => body.kind === 'tool-call' || body.kind === 'diff')

function peerTurnRows(
  rows: readonly AgentJournalRenderItem[],
  peer: BotTurnBeside,
  opened: number | null
): readonly AgentJournalRenderItem[] {
  const latest = rows.findLast((item) => isRootAgentJournalItem(item) && item.body.kind === 'turn')
  if (latest?.body.kind !== 'turn') {
    return []
  }
  const active =
    latest.body.state === 'running' ||
    opened === null ||
    (latest.body.completedAt ?? opened) >= opened
  if (!active) {
    return []
  }
  return rows.filter(
    (item) =>
      (peer.scannedThrough === null || item.sequence > peer.scannedThrough) &&
      (item.turnScope?.kind === 'turn'
        ? item.turnScope.turnItemId === latest.itemId
        : item.sequence >= latest.sequence)
  )
}

// An empty id keeps the source and Undo without naming an unproven writer.
async function memoryWriter(args: {
  chats: BotChatJournal
  peers: readonly BotTurnBeside[]
  sessionId: string
  ownRows: readonly AgentJournalRenderItem[]
  windowEdited: boolean
  folder: string
  before: string
  after: string
  change: BotMemoryChange
  opened: number | null
}): Promise<string> {
  const { chats, peers, sessionId, ownRows, windowEdited, folder, before, after, change, opened } =
    args
  if (peers.length === 0) {
    return windowEdited ? sessionId : ''
  }
  if (peers.length > MAX_CONCURRENT_WRITER_PEERS || !onlyBotMemoryFactsChanged(before, after)) {
    return ''
  }
  const writers =
    windowEdited && wroteMemoryFacts(ownRows, folder, change, before) ? [sessionId] : []
  const peerRowsList = await Promise.all(
    peers.map((peer) => chats.latestTurn(peer.sessionId).catch(() => []))
  )
  for (const [index, peer] of peers.entries()) {
    const turn = peerTurnRows(peerRowsList[index] ?? [], peer, opened)
    if (wroteMemoryFacts(turn, folder, change, before)) {
      writers.push(peer.sessionId)
      if (writers.length > 1) {
        return ''
      }
    }
  }
  return writers.length === 1 ? writers[0]! : ''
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
    .after(
      entry.botId,
      async (recorded) => {
        const soul = await fs.readText(join(entry.folder, 'SOUL.md'))
        const since = given.get(sessionId)?.scannedThrough ?? entry.scannedThrough
        const journal = await readItems(since)
        const { items } = journal
        const turn = since === null ? items : items.filter((item) => item.sequence > since)
        // The other conversations, read only when this end can take a fact into the shared
        // baseline: their outside turns may have written it.
        const own = { sessionId, scannedThrough: since, turn }
        const opened = turnOpenedAt(items, turnId)
        const { label, alone, alongside } = besideTurn(own, opened, chats, () =>
          [...given]
            .filter(([id, other]) => id !== sessionId && other.botId === entry.botId)
            .map(([id, other]) => ({ sessionId: id, scannedThrough: other.scannedThrough }))
        )
        const ended = turnRows(journal, turnId, turn)
        const edited = hasEditRow(ended)
        const ownRows = since === null ? ended : turn
        const windowEdited = edited || hasEditRow(ownRows)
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
        const hasChange = change !== null && !isEmptyBotMemoryChange(change)
        const by = hasChange ? await label() : null
        // Read through the head: an empty window (a refused send's end names no turn row) must
        // not leave the mark at 0, which would make the next end's window the whole chat.
        const scanned = journal.head ?? items.reduce((max, item) => Math.max(max, item.sequence), 0)
        const wroteSoul =
          since !== null && ended.some(({ body }) => writesHomeFile(body, entry.folder, 'SOUL.md'))
        const memory = fingerprint(tagged.text)
        // Only a file the turn changed has anything to take; an unchanged one is already had.
        const changed =
          memoryAtStart !== null &&
          memory !== memoryAtStart &&
          // Not when facts were put back or kept out: its next turn is sent them.
          isEmptyBotMemoryChange(tagged.kept) &&
          edited
        const commitChange = hasChange
          ? change
          : recorded === null
            ? botMemoryChange('', tagged.text)
            : null
        const writer =
          commitChange && !isEmptyBotMemoryChange(commitChange)
            ? await memoryWriter({
                chats,
                peers: await alongside(),
                sessionId,
                ownRows,
                windowEdited,
                folder: entry.folder,
                before,
                after: tagged.text,
                change: commitChange,
                opened
              })
            : tagged.text !== recorded
              ? windowEdited && (await alone())
                ? sessionId
                : ''
              : sessionId
        const start = receiptAtStart?.memory ?? ''
        const knownWrite =
          changed &&
          ((await alone()) ||
            (writer === sessionId &&
              receiptAtStart !== null &&
              onlyBotMemoryFactsChanged(start, tagged.text) &&
              ((hasChange && start === before) ||
                wroteMemoryFacts(
                  ownRows,
                  entry.folder,
                  botMemoryChange(start, tagged.text),
                  start
                ))))
        const now = given.get(sessionId) ?? entry
        const ownMemory =
          knownWrite &&
          now.memory !== null &&
          // The file at the turn's start was what the agent had.
          memoryAtStart === now.memory &&
          // This chat's own record changes (its Forget, its turn ends) are not another writer's.
          !record.changedBesides(entry.botId, sessionId, now.memoryRecord)
        // Advance memoryRecord past an unnamed commit when this chat already holds the same file.
        const caughtUp =
          !ownMemory &&
          isEmptyBotMemoryChange(tagged.kept) &&
          now.memory === memory &&
          !record.changedBesides(entry.botId, sessionId, now.memoryRecord)
        update(sessionId, {
          scannedThrough: scanned,
          ...(wroteSoul ? { soul: fingerprint(soul) } : {}),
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
        if (!isEmptyBotMemoryChange(tagged.kept)) {
          const keptBy =
            windowEdited && ((await alone()) || (hasChange && writer === sessionId))
              ? sessionId
              : ''
          record.noted(entry.botId, { kind: 'kept', sessionId: keptBy }, tagged.kept)
        }
        // When drop-protection rewrote the file, commit as unnamed so the writer hears about it too.
        const onCommitted = caughtUp
          ? (version: number) =>
              given.get(sessionId)?.memory === memory &&
              update(sessionId, { memoryRecord: version })
          : undefined
        return {
          text: tagged.text,
          writer: isEmptyBotMemoryChange(tagged.kept) ? writer : '',
          ...(onCommitted ? { onCommitted } : {})
        }
      },
      sessionId
    )
    .catch(() => {})
}
