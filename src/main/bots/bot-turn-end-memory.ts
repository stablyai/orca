// A bot chat's turn end: tags MEMORY.md's new lines, receipts the turn's own committed writes, and
// records what of SOUL.md, MEMORY.md and memory/ the chat's next turn already knows.
import type { AgentSessionBotContextKeysPatch } from '../../shared/agent-session/lifecycle/agent-session-record'
import { toolCallHasSideEffects } from '../../shared/agent-session/requests/tool-call-side-effects'
import type {
  AgentJournalPlainStatusItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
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
import { writtenHomeFileText, wroteMemoryFacts } from './bot-turn-source'
import {
  besideTurn,
  type BotChatJournal,
  eligibleTurnPeers,
  turnOpenedAt,
  turnRows,
  turnSettledAt
} from './bot-turn-rows'
import type { BotHomeFilesystem } from './bot-home'
import { type BotMemoryRecord, tagBotMemoryFile } from './bot-memory-record'
import { readdGuard, turnEndKeepOut } from './bot-memory-readd-guard'
import { writeBotTurnMemoryReceipt } from './bot-turn-memory-receipt'
import { MAX_CONCURRENT_WRITER_PEERS, memoryWriter } from './bot-turn-memory-writer'
import { settleDisabledBotTurnEnd } from './bot-turn-end-memory-disabled'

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
  isNativeMemoryEnabled?: (botId: string) => boolean
}

const hasEditRow = (rows: readonly AgentJournalRenderItem[]): boolean =>
  rows.some(
    ({ body }) =>
      body.kind === 'diff' ||
      (body.kind === 'tool-call' && toolCallHasSideEffects(body.name, body.input))
  )

// The bot's own SOUL.md or MEMORY.md edit is what its next turn already knows; any other change
// stays unrecorded so the next turn sends it. A MEMORY.md change made during the turn is the
// bot's own, however it wrote it, unless Orca saw another writer: a record change (another
// chat's turn end, Settings, Forget, Undo, tidy-up) or an overlapping turn without a matching edit.
// One made before the turn started is never its own. SOUL.md, which has no record, counts only
// the turn's edit rows.
/** The turn end's work, for the chat's next read to wait on; null when the session isn't a bot's. */
export function endBotTurnMemory(
  {
    fs,
    chats,
    record,
    given,
    update,
    readTopics,
    compactionGeneration,
    isNativeMemoryEnabled
  }: BotTurnEndMemory,
  sessionId: string,
  turnId: string,
  readItems: (since: number | null) => Promise<TurnEndedRows>,
  writeNote?: (clientMessageId: string, body: AgentJournalPlainStatusItem) => Promise<void>,
  recordBotContextKeys?: (keys: AgentSessionBotContextKeysPatch) => void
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
  if (!entry.nativeMemoryOn || isNativeMemoryEnabled?.(entry.botId) === false) {
    // Keep the source window open until an enabled turn reconciles MEMORY.md.
    return settleDisabledBotTurnEnd({
      sessionId,
      turnId,
      entry,
      given,
      endEpoch,
      compactionGen,
      readItems,
      compactionGeneration,
      update,
      recordBotContextKeys
    }).catch(() => {})
  }
  return record
    .after(
      entry.botId,
      async (recorded) => {
        if (isNativeMemoryEnabled?.(entry.botId) === false) {
          await settleDisabledBotTurnEnd({
            sessionId,
            turnId,
            entry,
            given,
            endEpoch,
            compactionGen,
            readItems,
            compactionGeneration,
            update,
            recordBotContextKeys
          })
          return undefined
        }
        const since = given.get(sessionId)?.scannedThrough ?? entry.scannedThrough
        const journal = await readItems(since)
        const { items } = journal
        const turn = since === null ? items : items.filter((item) => item.sequence > since)
        // The other conversations, read only when this end can take a fact into the shared
        // baseline: their outside turns may have written it.
        const own = { sessionId, scannedThrough: since, turn }
        const opened = turnOpenedAt(items, turnId)
        const { label, alone, alongside } = besideTurn(
          own,
          opened,
          chats,
          () => eligibleTurnPeers(given, sessionId, entry.botId, opened),
          MAX_CONCURRENT_WRITER_PEERS
        )
        const ended = turnRows(journal, turnId, turn)
        const edited = hasEditRow(ended)
        const ownRows = since === null ? ended : turn
        const windowEdited = edited || (ownRows !== ended && hasEditRow(ownRows))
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
        const soulEdit = since !== null ? writtenHomeFileText(ended, entry.folder, 'SOUL.md') : null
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
            ? await memoryWriter(
                chats,
                alongside,
                sessionId,
                ownRows,
                windowEdited,
                entry.folder,
                before,
                tagged.text,
                commitChange,
                opened
              )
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
          uncompacted && now.turnEpoch === endEpoch && now.soul !== null && soulEdit?.text != null
            ? fingerprint(soulEdit.text)
            : null
        // A partial edit leaves the agent's copy unknown, so the next turn sends the file again.
        const invalidatedSoul =
          uncompacted &&
          now.turnEpoch === endEpoch &&
          now.soul !== null &&
          soulEdit !== null &&
          soulEdit.text === null
        const settledAt =
          now.turnEpoch === endEpoch
            ? turnSettledAt(items, turn, turnId, now.lastTurnCompletedAt)
            : null
        update(sessionId, {
          scannedThrough: scanned,
          ...(settledAt !== null ? { lastTurnCompletedAt: settledAt, turnActive: false } : {}),
          ...(ownSoul !== null ? { soul: ownSoul } : invalidatedSoul ? { soul: null } : {}),
          ...(ownMemory
            ? {
                memory,
                memoryText: botMemoryKnown(now.memoryText, tagged.text),
                memoryRecord: record.version(entry.botId)
              }
            : {})
        })
        if (uncompacted && (ownSoul !== null || invalidatedSoul || ownMemory)) {
          recordBotContextKeys?.({
            ...(ownSoul !== null ? { soul: ownSoul } : invalidatedSoul ? { soul: null } : {}),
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
