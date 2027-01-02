// A bot chat's turn end: tags MEMORY.md's new lines, receipts the turn's own committed writes, and
// records what of SOUL.md, MEMORY.md and memory/ the chat's next turn already knows.
import { join } from 'node:path'
import type { AgentSessionBotContextKeys } from '#shared/agent-session/lifecycle/agent-session-record'
import { toolCallMayWriteFiles } from '#shared/agent-session/requests/tool-call-side-effects'
import type {
  AgentJournalPlainStatusItem,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  type BotMemoryChange,
  botMemoryChange,
  isEmptyBotMemoryChange,
  onlyBotMemoryFactsChanged
} from '#shared/bot-memory-lines'
import { endedChatTurnRow } from '../../external-conversations/external-conversation-turn-opener'
import type { TurnEndedRows } from '../../native-chat/agent-session-wire/structured-agent-session-turn-context'
import {
  type BotMemoryTopics,
  botMemoryTopicsKey,
  botMemoryKnown,
  botTurnFingerprint as fingerprint
} from './bot-turn-memory-update'
import {
  type BotTurnGiven as Given,
  noteBotPromptUpdates,
  readThroughKey,
  runningBotTurn
} from '../turns/bot-turn-given'
import {
  memoryFactProof,
  turnMayTouchHomeFile,
  writtenHomeFileText,
  wroteMemoryFacts
} from '../turns/bot-turn-source'
import {
  besideTurn,
  type BotChatJournal,
  type BotTurnBeside,
  eligibleTurnPeers,
  peerTurnRows,
  turnOpenedAt,
  turnRows,
  turnSettledAt
} from '../turns/bot-turn-rows'
import type { BotHomeFilesystem } from '../workspaces/bot-home'
import { type BotMemoryRecord, tagBotMemoryFile } from './bot-memory-record'
import type { BotSoulRecord } from './bot-soul-record'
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
  soul?: Pick<BotSoulRecord, 'hears' | 'look' | 'wrote'> | undefined
  /** Per session, what the chat's agent was given. */
  given: ReadonlyMap<string, Given>
  update: (sessionId: string, fields: Partial<Omit<Given, 'botId' | 'folder'>>) => void
  readTopics: (folder: string) => Promise<BotMemoryTopics>
  compactionGeneration: (sessionId: string) => number
}

/** Bound peer journal reads when many chats overlap on one bot. */
const MAX_CONCURRENT_WRITER_PEERS = 8

const hasEditRow = (rows: readonly AgentJournalRenderItem[]): boolean =>
  rows.some(
    ({ body }) =>
      body.kind === 'diff' ||
      (body.kind === 'tool-call' && toolCallMayWriteFiles(body.name, body.input))
  )

function notePromptEdits(entry: Given, rows: readonly AgentJournalRenderItem[]): void {
  const files = entry.pendingPrompt ?? entry.prompt?.files
  if (files) {
    noteBotPromptUpdates(entry, {
      memory: !files.memoryUpdated && turnMayTouchHomeFile(rows, entry.folder, 'MEMORY.md'),
      soul: !files.soulUpdated && turnMayTouchHomeFile(rows, entry.folder, 'SOUL.md')
    })
  }
}

async function noteSoulEdit(
  soul: Pick<BotSoulRecord, 'look' | 'wrote'>,
  { botId, folder }: Given,
  ended: readonly AgentJournalRenderItem[],
  { sessionId, turnItemId }: { sessionId: string; turnItemId: string | undefined },
  alone: () => Promise<boolean>
): Promise<void> {
  // Only its edit of the file is proof: another program may have written it meanwhile.
  if (!writtenHomeFileText(ended, folder, 'SOUL.md')) {
    soul.look(botId, folder)
    return
  }
  const turn = (await alone()) ? { turnItemId } : {}
  soul.wrote(botId, folder, { kind: 'chat', sessionId, ...turn })
}

/** The ended turn, if it edited MEMORY.md itself and its team hears of it. */
const memoryEditTurn = (
  soul: BotTurnEndMemory['soul'],
  { botId, folder }: Given,
  items: readonly AgentJournalRenderItem[],
  ended: readonly AgentJournalRenderItem[],
  turnId: string
): string | undefined =>
  soul?.hears(botId) && writtenHomeFileText(ended, folder, 'MEMORY.md')
    ? endedChatTurnRow(items, turnId)?.itemId
    : undefined

async function memoryWriter(
  chats: BotChatJournal,
  alongside: () => Promise<readonly BotTurnBeside[]>,
  sessionId: string,
  ownRows: readonly AgentJournalRenderItem[],
  windowEdited: boolean,
  folder: string,
  before: string,
  after: string,
  change: BotMemoryChange,
  opened: number | null
): Promise<string> {
  const onlyFacts = onlyBotMemoryFactsChanged(before, after)
  if (!onlyFacts && !windowEdited) {
    return ''
  }
  const peers = await alongside()
  if (peers.length === 0) {
    return windowEdited ? sessionId : ''
  }
  if (peers.length > MAX_CONCURRENT_WRITER_PEERS || !onlyFacts) {
    return ''
  }
  const ownProof = windowEdited ? memoryFactProof(ownRows, folder, change, before) : 'none'
  if (ownProof === 'truncated') {
    return ''
  }
  const writers = ownProof === 'wrote' ? [sessionId] : []
  const peerRowsList = await Promise.all(
    peers.map((peer) => chats.latestTurn(peer.sessionId).catch(() => null))
  )
  // A failed or truncated peer read is missing evidence, not proof that the peer wrote nothing.
  if (peerRowsList.some((rows) => rows === null)) {
    return ''
  }
  for (const [index, peer] of peers.entries()) {
    const proof = memoryFactProof(
      peerTurnRows(peerRowsList[index] ?? [], peer, opened),
      folder,
      change,
      before
    )
    if (proof === 'truncated') {
      return ''
    }
    if (proof === 'wrote') {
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
  { fs, chats, record, soul, given, update, readTopics, compactionGeneration }: BotTurnEndMemory,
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
    ...runningBotTurn(endEpoch)
  })
  let keys: AgentSessionBotContextKeys | undefined
  return record
    .after(
      entry.botId,
      async (recorded) => {
        const since = given.get(sessionId)?.scannedThrough ?? entry.scannedThrough
        const journal = await readItems(since)
        const { items, cursor } = journal
        const turn = since === null ? items : items.filter((item) => item.sequence > since)
        // The other conversations, read only when this end can take a fact into the shared
        // baseline: their outside turns may have written it.
        const opened = turnOpenedAt(items, turnId)
        const { label, alone, alongside } = besideTurn(
          { sessionId, scannedThrough: since, resumedAfter: entry.resumedAfter, turn },
          opened,
          chats,
          () => eligibleTurnPeers(given, sessionId, entry.botId, opened),
          MAX_CONCURRENT_WRITER_PEERS,
          recorded !== null
        )
        const ended = turnRows(journal, turnId, turn)
        const edited = hasEditRow(ended)
        const ownRows = since === null ? ended : turn
        const windowEdited = edited || (ownRows !== ended && hasEditRow(ownRows))
        if (windowEdited) {
          notePromptEdits(entry, ownRows)
        }
        if (edited && soul?.hears(entry.botId)) {
          const turnItemId = endedChatTurnRow(items, turnId)?.itemId
          await noteSoulEdit(soul, entry, ended, { sessionId, turnItemId }, alone)
        }
        const topics = edited ? await readTopics(entry.folder) : new Map()
        // memory/ by the MEMORY.md rule, with no record: the turn's own when it ran alone, from
        // the files the agent had at its start.
        const hadTopics = given.get(sessionId)?.topics
        if (
          edited &&
          hadTopics &&
          botMemoryTopicsKey(hadTopics) === topicsAtStart &&
          botMemoryTopicsKey(topics) !== topicsAtStart &&
          (await alone())
        ) {
          update(sessionId, { topics })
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
        const head = cursor?.sequence ?? items.reduce((max, row) => Math.max(max, row.sequence), 0)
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
        noteBotPromptUpdates(entry, { memory: knownWrite })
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
        const ownKeys = {
          ...(ownSoul !== null ? { soul: ownSoul } : {}),
          ...(ownMemory ? { memory } : {})
        }
        update(sessionId, {
          ...ownKeys,
          scannedThrough: head,
          ...(now.untaggedEpoch === endEpoch ? { untaggedEpoch: null } : {}),
          ...(settledAt !== null ? { lastTurnCompletedAt: settledAt, turnActive: false } : {}),
          ...(ownMemory
            ? {
                memoryText: botMemoryKnown(now.memoryText, tagged.text),
                memoryRecord: record.version(entry.botId)
              }
            : {})
        })
        keys = { ...ownKeys, ...(cursor ? { readThrough: readThroughKey(cursor) } : {}) }
        if (change) {
          const author = { kind: 'chat', sessionId: writer, source: by } as const
          const turnItemId =
            writer === sessionId ? memoryEditTurn(soul, entry, items, ended, turnId) : undefined
          record.noted(entry.botId, author, change, turnItemId)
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
    .then(() => keys && recordBotContextKeys?.(keys))
    .catch(() => {})
}
