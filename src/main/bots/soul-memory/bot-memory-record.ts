// MEMORY.md as Orca last recorded it, per bot. A chat's turn end puts back what a write lost against
// it; a change through here (Settings, Forget, Undo) is the one way a fact leaves it. Every change to
// the record runs as one step on the bot's queue, and lands in the bot's memory history.
import { join } from 'node:path'
import {
  applyBotMemoryChange,
  type BotMemoryChange,
  botMemoryChange,
  type BotMemoryLine,
  botMemoryFactKeys,
  botMemoryLineKey,
  dropBotMemoryFact,
  isEmptyBotMemoryChange,
  tagBotMemoryChanges
} from '#shared/bot-memory-lines'
import type { BotMemoryAuthor } from '#shared/bots/soul-memory/bot-memory-history'
import type { BotHomeFilesystem } from '../workspaces/bot-home'
import {
  type BotMemoryHistory,
  createBotMemoryHistory,
  NO_BOT_MEMORY_HISTORY
} from './bot-memory-history'

const REWRITE_ATTEMPTS = 3
/** Lines a bot's removals are remembered for; the oldest goes first. */
const REMOVALS_KEPT = 256
const NO_CHANGE: BotMemoryChange = { added: [], removed: [] }

/** Null: not known yet, so a turn end takes everything in the file as new. `version` counts the
 *  record's changes; `writers` holds the last one each chat made ('' for any other writer);
 *  `removedAt` the version each line (see removalKey) was last taken out by a change. */
type Recorded = {
  text: string | null
  settled: Promise<unknown>
  version: number
  writers: Map<string, number>
  removedAt: Map<string, number>
}

const unknownRecord = (text: string | null): Recorded => ({
  text,
  settled: Promise.resolve(),
  version: 0,
  writers: new Map(),
  removedAt: new Map()
})

/** A line as written, spacing aside: a copy read before its removal holds it so, where a fact
 *  written again since (dated anew, say) differs. */
const removalKey = (line: string): string => line.replace(/\s+/g, ' ').trim()

/** The record as `text`, a new version written by `writer`. */
function commit(entry: Recorded, text: string | null, writer: string): void {
  entry.text = text
  entry.version += 1
  entry.writers.set(writer, entry.version)
}

/** Notes `lines` as taken out at the record's version. */
function noteRemoved({ removedAt, version }: Recorded, lines: readonly BotMemoryLine[]): void {
  for (const { line } of lines) {
    const key = removalKey(line)
    removedAt.delete(key)
    removedAt.set(key, version)
  }
  for (const key of removedAt.keys()) {
    if (removedAt.size <= REMOVALS_KEPT) {
      break
    }
    removedAt.delete(key)
  }
}

/** What a change did to the file, and to the record beyond it. A fact keeps each line the file had
 *  for it, so Undo can put them all back. */
function changeOfBoth(file: BotMemoryChange, record: BotMemoryChange): BotMemoryChange {
  const both = (ours: BotMemoryLine[], theirs: BotMemoryLine[]): BotMemoryLine[] => {
    const known = new Set(ours.map(botMemoryLineKey))
    return [...ours, ...theirs.filter((line) => !known.has(botMemoryLineKey(line)))]
  }
  return {
    added: both(file.added, record.added),
    removed: both(file.removed, record.removed)
  }
}

/** `turnItemId`: the ended turn of the chat that wrote it, where one is known. */
type BotMemoryListener = (
  botId: string,
  by: BotMemoryAuthor,
  made: BotMemoryChange,
  turnItemId?: string
) => void

export type BotMemoryRecord = ReturnType<typeof createBotMemoryRecord>

export function createBotMemoryRecord(
  fs: Pick<BotHomeFilesystem, 'readText' | 'replaceText' | 'writeText'>,
  history: BotMemoryHistory = NO_BOT_MEMORY_HISTORY
) {
  const bots = new Map<string, Recorded>()
  const listeners = new Set<BotMemoryListener>()

  /** Runs `step` after the bot's earlier steps; what it returns is recorded, undefined keeps the
   *  record, as written by the returned writer or chat `by` (absent: anyone else). Rejects with the step's error,
   *  recording nothing. */
  const after = async (
    botId: string,
    step: (
      text: string | null
    ) => Promise<
      | string
      | null
      | undefined
      | { text: string; writer: string; onCommitted?: (version: number) => void }
    >,
    by?: string
  ): Promise<void> => {
    let entry = bots.get(botId)
    if (!entry) {
      entry = unknownRecord(null)
      bots.set(botId, entry)
    }
    const recorded = entry
    const run = recorded.settled.then(async () => {
      const result = await step(recorded.text)
      const { text, writer, onCommitted } =
        result && typeof result === 'object'
          ? result
          : { text: result, writer: by ?? '', onCommitted: undefined }
      if (text !== undefined && text !== recorded.text) {
        commit(recorded, text, writer)
        onCommitted?.(recorded.version)
      }
    })
    recorded.settled = run.catch(() => {})
    await run
  }

  /** A history row for `change`, queued now so later reads see it; a history that can't be
   *  written never fails the change. */
  const noted: BotMemoryListener = (botId, by, made, turnItemId) => {
    void history.append(botId, by, made)
    if (!isEmptyBotMemoryChange(made)) {
      listeners.forEach((listener) => listener(botId, by, made, turnItemId))
    }
  }

  /**
   * Makes the change `make` asks for on MEMORY.md as it is now and on the record (which starts
   * from the file when not known yet), as one step and one history row; what the file and the
   * record took. A missing file starts empty and is created only while still missing. Throws when
   * the file can't be read, every guarded write lost, `make` throws, or `beforeWrite` (given what
   * the file will lose and gain, and run again on a retry) throws: MEMORY.md is then unchanged.
   */
  const change = async (
    botId: string,
    folder: string,
    by: BotMemoryAuthor,
    make: (file: string, record: string | null) => BotMemoryChange | Promise<BotMemoryChange>,
    beforeWrite?: (made: BotMemoryChange) => Promise<void>,
    signal?: AbortSignal
  ): Promise<BotMemoryChange> => {
    signal?.throwIfAborted()
    const path = join(folder, 'MEMORY.md')
    let made = NO_CHANGE
    const writer = by.kind === 'bot' ? by.sessionId : undefined
    const pending = after(
      botId,
      async (text) => {
        let unreadable = false
        for (let attempt = 0; attempt < REWRITE_ATTEMPTS; attempt += 1) {
          signal?.throwIfAborted()
          const current = await fs.readText(path)
          signal?.throwIfAborted()
          const base = current ?? ''
          const asked = await make(base, text)
          signal?.throwIfAborted()
          const next = applyBotMemoryChange(base, asked)
          const recorded = text === null ? next : applyBotMemoryChange(text, asked)
          unreadable = current === null
          const fromFile = botMemoryChange(base, next)
          await beforeWrite?.(fromFile)
          signal?.throwIfAborted()
          const wrote =
            current === null
              ? await fs.writeText(path, next, { exclusive: true })
              : next === current || (await fs.replaceText(path, current, next))
          if (wrote) {
            const fromRecord = text === null ? NO_CHANGE : botMemoryChange(text, recorded)
            const inFile = new Set(
              asked.added.filter((line) => line.alreadyInFile).map(botMemoryLineKey)
            )
            const added = fromRecord.added.map((line) =>
              inFile.has(botMemoryLineKey(line)) ? { ...line, alreadyInFile: true } : line
            )
            made = changeOfBoth(fromFile, { ...fromRecord, added })
            if (owner && bots.get(botId) === owner) {
              noted(botId, by, made)
              // Both wordings, where the file's and the record's differ (a source tag dropped).
              const removed = [...fromFile.removed, ...fromRecord.removed]
              if (removed.length > 0) {
                // A version of its own, though the record's text stays (a line only the file
                // had, or a launch read that landed it meanwhile): a turn starting after it may
                // add the line again.
                commit(owner, recorded, writer ?? '')
                noteRemoved(owner, removed)
              }
            }
            return recorded
          }
        }
        throw new Error(
          unreadable
            ? 'Could not read MEMORY.md; try again.'
            : 'MEMORY.md kept changing; try again.'
        )
      },
      writer
    )
    const owner = bots.get(botId)
    await pending
    return made
  }

  return {
    /** What a launch read, while the record is not known yet. A change still running replaces it
     *  with the file it confirmed, so this earlier read can't undo it. */
    started: (botId: string, text: string | null): void => {
      const entry = bots.get(botId)
      if (entry) {
        entry.text ??= text
      } else {
        bots.set(botId, unknownRecord(text))
      }
    },
    /** How many times the record has changed, while a step may still be running. */
    version: (botId: string): number => bots.get(botId)?.version ?? 0,
    /** Whether a writer other than chat `sessionId` changed the record after `version`. */
    changedBesides: (botId: string, sessionId: string, version: number): boolean =>
      [...(bots.get(botId)?.writers ?? [])].some(
        ([writer, last]) => writer !== sessionId && last > version
      ),
    /** Of `lines`, those a change took out after `version`: back only because a chat rewrote
     *  the file from a copy it read before. Not one whose fact another of `lines` states anew
     *  (dated again, say): a fact leaves the file whole, so that line would go too. */
    removedSince: (botId: string, version: number, lines: readonly string[]): string[] => {
      const removedAt = bots.get(botId)?.removedAt
      const factOf = (line: string) => botMemoryLineKey({ line, after: null })
      const back = lines.filter((line) => (removedAt?.get(removalKey(line)) ?? 0) > version)
      const backSet = new Set(back)
      const anew = new Set(lines.filter((line) => !backSet.has(line)).map(factOf))
      return back.filter((line) => !anew.has(factOf(line)))
    },
    after,
    change,
    noted,
    onNoted: (listener: BotMemoryListener): void => void listeners.add(listener),
    history: (botId: string) => history.list(botId),
    historyMoved: history.moved,
    undoneKnown: (botId: string, rowId: string) => history.undoneKnown(botId, rowId),
    whenUndoneKnown: (botId: string, then: () => void) => history.whenUndoneKnown(botId, then),
    /** Every history write queued so far, landed; for quit. */
    historySettled: () => history.settled(),
    /** Takes `fact` out of MEMORY.md and the record; false when neither had it. */
    forget: async (
      botId: string,
      folder: string,
      fact: string,
      by: BotMemoryAuthor
    ): Promise<boolean> => {
      const made = await change(botId, folder, by, (file, record) => ({
        added: [],
        removed: [file, record ?? ''].flatMap(
          (text) => botMemoryChange(text, dropBotMemoryFact(text, fact).text).removed
        )
      }))
      return made.removed.length > 0
    },
    /** Puts back what history row `id` changed, leaving alone any fact a later change touched,
     *  that is gone, or that the file already had; false when nothing was left to undo. */
    undo: async (botId: string, folder: string, id: string): Promise<boolean> => {
      const made = await change(botId, folder, { kind: 'undo', of: id }, async (file, record) => {
        // Read on the bot's queue, so the changes queued ahead of this Undo count as later.
        const rows = await history.list(botId)
        const index = rows.findIndex((entry) => entry.id === id)
        const row = rows[index]
        if (!row?.undoable) {
          throw new Error('This change can’t be undone.')
        }
        const later = new Set(
          rows
            .slice(0, index)
            // Orca holding the record against a write (a line put back or kept out) is no change.
            .filter(({ by }) => by.kind !== 'kept')
            .flatMap(({ change: { added, removed } }) =>
              [...added, ...removed].map(botMemoryLineKey)
            )
        )
        const inFile = botMemoryFactKeys(file)
        const present = new Set([...inFile, ...botMemoryFactKeys(record ?? '')])
        const live = row.change.added.filter(
          (line) => present.has(botMemoryLineKey(line) ?? '') && !later.has(botMemoryLineKey(line))
        )
        // An edit whose new words were changed since or are gone was superseded: the old words
        // stay out.
        const superseded = live.length < row.change.added.length
        return {
          added: superseded
            ? []
            : row.change.removed
                .filter((line) => !later.has(botMemoryLineKey(line)))
                // Only a Tidy-up's: undoing the Undo of an edit or a Forget takes the old words out again.
                .map((line) =>
                  row.by.kind === 'tidy-up' && inFile.has(botMemoryLineKey(line) ?? '')
                    ? { ...line, alreadyInFile: true }
                    : line
                ),
          removed: live.filter((line) => !line.alreadyInFile)
        }
      })
      return !isEmptyBotMemoryChange(made)
    },
    removed: (botId: string): void => {
      bots.delete(botId)
      history.removed(botId).catch((error: unknown) => {
        console.warn('[bots] memory history not removed', error)
      })
    }
  }
}

/** A chat's turn end: puts back the facts a write lost since the record's `before` (a fact leaves
 *  only through a change the record makes) and marks those written, onto the file only as it still
 *  is; what it put back. Null when it can't read the file or every try lost to another write, so the
 *  record stays and the next turn end tries again. */
export async function tagBotMemoryFile(
  fs: Pick<BotHomeFilesystem, 'readText' | 'replaceText'>,
  folder: string,
  before: string,
  /** Read only when the file has a fact `before` lacks: the only line a label marks. */
  label: () => Promise<string | null>,
  /** Of the lines the file has that `before` lacks, those to take back out (see readdGuard);
   *  absent while the record doesn't know the file, when every line reads as new. */
  keepOut?: (added: string[]) => Promise<string[]>
): Promise<{ text: string; kept: BotMemoryChange } | null> {
  const path = join(folder, 'MEMORY.md')
  for (let attempt = 0; attempt < REWRITE_ATTEMPTS; attempt += 1) {
    const current = await fs.readText(path)
    if (current === null) {
      return null
    }
    const lost = botMemoryChange(before, current).removed
    const restored = applyBotMemoryChange(current, { added: lost, removed: [] })
    const fresh = botMemoryChange(before, restored).added
    const out = keepOut && fresh.length > 0 ? await keepOut(fresh.map(({ line }) => line)) : []
    const kept = applyBotMemoryChange(restored, {
      added: [],
      removed: out.map((line) => ({ line, after: null }))
    })
    const added = fresh.length > out.length
    const tagged = tagBotMemoryChanges(before, kept, added ? await label() : null)
    if (tagged === current || (await fs.replaceText(path, current, tagged))) {
      return { text: tagged, kept: botMemoryChange(current, kept) }
    }
  }
  return null
}

/** The host's record, with history in Orca's data folder. */
export function hostBotMemoryRecord(
  fs: Pick<BotHomeFilesystem, 'readText' | 'replaceText' | 'writeText'>
): BotMemoryRecord {
  return createBotMemoryRecord(fs, createBotMemoryHistory())
}
