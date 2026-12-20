// A bot chat's turn end: tags MEMORY.md's new lines, receipts the turn's own committed writes, and
// records what of SOUL.md, MEMORY.md and memory/ the chat's next turn already knows.
import { join } from 'node:path'
import type { AgentSessionBotContextKeys } from '../../shared/agent-session/lifecycle/agent-session-record'
import { toolCallHasSideEffects } from '../../shared/agent-session/requests/tool-call-side-effects'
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
import {
  hasOwnerEdit,
  memoryFactProof,
  writtenHomeFileText,
  wroteMemoryFacts
} from './bot-turn-source'
import {
  besideTurn,
  type BotChatJournal,
  type BotTurnBeside,
  eligibleTurnPeers,
  peerTurnRows,
  turnOpenedAt,
  turnRows,
  turnSettledAt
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
  compactionGeneration: (sessionId: string) => number
}

/** Bound peer journal reads when many chats overlap on one bot. */
const MAX_CONCURRENT_WRITER_PEERS = 8

const isEditRow = ({ body }: AgentJournalRenderItem): boolean =>
  body.kind === 'diff' ||
  (body.kind === 'tool-call' && toolCallHasSideEffects(body.name, body.input))

async function memoryWriter(
  chats: BotChatJournal,
  alongside: () => Promise<readonly BotTurnBeside[]>,
  actor: { sessionId: string; rows: readonly AgentJournalRenderItem[]; edited: boolean },
  folder: string,
  before: string,
  after: string,
  change: BotMemoryChange,
  opened: number | null,
  window: { history: string | null; checkPeerSource: boolean }
) {
  const { sessionId, rows: ownRows, edited: windowEdited } = actor
  const onlyFacts = onlyBotMemoryFactsChanged(before, after)
  if (!onlyFacts && !windowEdited) {
    return null
  }
  const peers = await alongside()
  const own = { sessionId, rows: ownRows, partial: null }
  if (peers.length === 0 && window.history === null) {
    return windowEdited && hasOwnerEdit(ownRows, folder) ? own : null
  }
  if (peers.length > MAX_CONCURRENT_WRITER_PEERS || (peers.length > 0 && !onlyFacts)) {
    return null
  }
  const ownProof = windowEdited ? memoryFactProof(ownRows, folder, change, before) : 'none'
  if (ownProof === 'truncated') {
    // A matching full save identifies the chat without proving which facts came from the sender.
    return peers.length === 0 && writtenHomeFileText(ownRows, folder, 'MEMORY.md')?.text === after
      ? { sessionId, rows: [], partial: null }
      : null
  }
  let writer = ownProof === 'wrote' ? own : null
  let partial = typeof ownProof === 'object' ? { rows: ownRows, ...ownProof } : null
  const peerRowsList = await Promise.all(
    peers.map((peer) => chats.latestTurn(peer.sessionId, window.checkPeerSource).catch(() => null))
  )
  // A failed or truncated peer read is missing evidence, not proof that the peer wrote nothing.
  if (peerRowsList.some((rows) => rows === null)) {
    return null
  }
  for (const [index, peer] of peers.entries()) {
    const rows = peerTurnRows(peerRowsList[index] ?? [], peer, opened)
    const proof = memoryFactProof(rows, folder, change, before)
    if (proof === 'truncated' || (proof !== 'none' && (writer || partial))) {
      return null
    }
    if (proof === 'wrote') {
      writer = { sessionId: peer.sessionId, rows, partial: null }
    } else if (typeof proof === 'object') {
      partial = { rows, ...proof }
    }
  }
  return partial ? { sessionId: '', ...partial } : writer
}

// The bot's own SOUL.md or MEMORY.md edit is what its next turn already knows; any other change
// stays unrecorded so the next turn sends it. A MEMORY.md change made during the turn is the
// bot's own, however it wrote it, unless Orca saw another writer: a record change (another
// chat's turn end, Settings, Forget, Undo, tidy-up) or an overlapping turn without a matching edit.
// One made before the turn started is never its own. SOUL.md, which has no record, counts only
// the turn's edit rows.
/** The turn end's work, for the chat's next read to wait on; null when the session isn't a bot's. */
export function endBotTurnMemory(
  { fs, chats, record, given, update, readTopics, compactionGeneration }: BotTurnEndMemory,
  sessionId: string,
  turnId: string,
  readItems: (since: number | null) => Promise<TurnEndedRows>,
  writeNote?: (clientMessageId: string, body: AgentJournalPlainStatusItem) => Promise<void>,
  recordBotContextKeys?: (keys: AgentSessionBotContextKeys) => void
): Promise<unknown> | null {
  const entry = given.get(sessionId)
  if (!entry) {
    return null
  }
  const compactionGen = compactionGeneration(sessionId)
  const { memoryAtStart, topicsAtStart, receiptAtStart } = entry
  const endEpoch = entry.turnEpoch + 1
  update(sessionId, {
    memoryAtStart: null,
    topicsAtStart: null,
    receiptAtStart: null,
    turnEpoch: endEpoch,
    turnActive: true
  })
  return record
    .after(
      entry.botId,
      async (recorded) => {
        const since = given.get(sessionId)?.scannedThrough ?? entry.scannedThrough
        const journal = await readItems(since)
        const { items } = journal
        const turn = since === null ? items : items.filter((item) => item.sequence > since)
        // The other conversations, read only when this end can take a fact into the shared
        // baseline: their outside turns may have written it.
        const own = { sessionId, scannedThrough: since, turn }
        const opened = turnOpenedAt(items, turnId)
        const { sources, alone, alongside } = besideTurn(
          own,
          opened,
          chats,
          () => eligibleTurnPeers(given, sessionId, entry.botId, opened),
          MAX_CONCURRENT_WRITER_PEERS
        )
        const ended = turnRows(journal, turnId, turn)
        const edited = ended.some(isEditRow)
        const ownRows = since === null ? ended : turn
        const windowEdited = edited || (ownRows !== ended && ownRows.some(isEditRow))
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
        const attribute = async (after: string, change: BotMemoryChange, recheck = false) => {
          const window = await sources()
          const writer = await memoryWriter(
            chats,
            alongside,
            { sessionId, rows: ownRows, edited: windowEdited },
            entry.folder,
            before,
            after,
            change,
            opened,
            recheck ? { ...window, checkPeerSource: false } : window
          )
          const evidence =
            writer && window.history && hasOwnerEdit(writer.rows, entry.folder)
              ? undefined
              : writer?.rows
          const label = window.inline(evidence)
          return { writer: writer?.sessionId ?? '', label, partial: writer?.partial ?? null }
        }
        const tagged = await tagBotMemoryFile(fs, entry.folder, before, attribute, keepOut)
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
        const by = hasChange ? (await sources()).history : null
        // Read through the head: an empty window (a refused send's end names no turn row) must
        // not leave the mark at 0, which would make the next end's window the whole chat.
        const scanned = journal.head ?? items.reduce((max, item) => Math.max(max, item.sequence), 0)
        const soulEdit = since !== null ? writtenHomeFileText(ended, entry.folder, 'SOUL.md') : null
        const soulText = soulEdit
          ? (soulEdit.text ?? (await fs.readText(join(entry.folder, 'SOUL.md'))))
          : null
        const memory = fingerprint(tagged.text)
        // Only a file the turn changed has anything to take; an unchanged one is already had.
        const changed =
          memoryAtStart !== null &&
          memory !== memoryAtStart &&
          // Not when facts were put back or kept out: its next turn is sent them.
          isEmptyBotMemoryChange(tagged.kept) &&
          edited
        let writer =
          tagged.writer ??
          (tagged.text === recorded || (windowEdited && (await alone())) ? sessionId : '')
        // A peer's edit can finish without changing the file again. Recheck before crediting the chat.
        if (writer && hasChange && (await alongside()).some((p) => p.sessionId !== writer)) {
          const confirmed = await attribute(tagged.text, change, true)
          writer = confirmed.writer === writer ? writer : ''
        }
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
        const uncompacted = compactionGeneration(sessionId) === compactionGen
        const ownMemory =
          uncompacted &&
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
        const ownSoul =
          uncompacted && soulEdit !== null && now.soul !== null ? fingerprint(soulText) : null
        const settledAt =
          now.turnEpoch === endEpoch
            ? turnSettledAt(items, turn, turnId, now.lastTurnCompletedAt)
            : null
        update(sessionId, {
          scannedThrough: scanned,
          ...(settledAt !== null ? { lastTurnCompletedAt: settledAt, turnActive: false } : {}),
          ...(ownSoul !== null ? { soul: ownSoul } : {}),
          ...(ownMemory
            ? {
                memory,
                memoryText: botMemoryKnown(now.memoryText, tagged.text),
                memoryRecord: record.version(entry.botId)
              }
            : {})
        })
        if (uncompacted && (ownSoul !== null || ownMemory)) {
          recordBotContextKeys?.({
            ...(ownSoul !== null ? { soul: ownSoul } : {}),
            ...(ownMemory ? { memory } : {})
          })
        }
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
