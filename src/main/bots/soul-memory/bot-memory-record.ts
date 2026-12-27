// MEMORY.md as Orca last recorded it, per bot. A chat's turn end puts back what a write lost against
// it; a change through here (Settings, Forget, Undo) is the one way a fact leaves it. Every change to
// the record runs as one step on the bot's queue, and lands in the bot's memory history.
import { randomUUID } from 'node:crypto'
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
} from '../../../shared/bot-memory-lines'
import type { BotMemoryAuthor } from '../../../shared/bots/soul-memory/bot-memory-history'
import type { BotHomeFilesystem } from '../workspaces/bot-home'
import {
  type BotMemoryHistory,
  createBotMemoryHistory,
  NO_BOT_MEMORY_HISTORY
} from './bot-memory-history'

import {
  locateLines,
  restoreLines,
  reverseSide,
  UncertainMemoryPosition,
  type MemoryEffects
} from './bot-memory-restore'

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
  // Owner wording is safe to put back, but must not hide a chat's source at turn end.
  confirmations: Map<string, BotMemoryLine>
  // An Undo that left these copies in place must not indirectly remove them via the guard.
  preserved: Set<string>
  removedAt: Map<string, number>
}

const unknownRecord = (text: string | null): Recorded => ({
  text,
  settled: Promise.resolve(),
  version: 0,
  writers: new Map(),
  confirmations: new Map(),
  preserved: new Set(),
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

type Request = BotMemoryChange & {
  confirmation?: boolean
  forget?: boolean
  editorBefore?: string
  undo?: { file: string; record: string }
}
function locatedChange(before: string, after: string, change: BotMemoryChange) {
  return { added: locateLines(after, change.added), removed: locateLines(before, change.removed) }
}

// A fact-level diff cannot see an Undo that removed only one of several copies.
function undoChange(before: string, after: string): BotMemoryChange {
  if (before === after) {
    return NO_CHANGE
  }
  const remaining = new Map<string, number>()
  for (const { line } of botMemoryChange('', after).added) {
    remaining.set(line, (remaining.get(line) ?? 0) + 1)
  }
  const removed = botMemoryChange('', before).added.filter(({ line }) => {
    const count = remaining.get(line) ?? 0
    if (!count) {
      return true
    }
    remaining.set(line, count - 1)
    return false
  })
  return { added: botMemoryChange(before, after).added, removed }
}

export type BotMemoryRecord = ReturnType<typeof createBotMemoryRecord>

export function createBotMemoryRecord(
  fs: Pick<BotHomeFilesystem, 'readText' | 'replaceText' | 'writeText'>,
  history: BotMemoryHistory = NO_BOT_MEMORY_HISTORY
) {
  const bots = new Map<string, Recorded>()
  const session = randomUUID()

  /** Runs `step` after the bot's earlier steps; what it returns is recorded, undefined keeps the
   *  record, as written by the returned writer or chat `by` (absent: anyone else). Rejects with the step's error,
   *  recording nothing. */
  const after = async (
    botId: string,
    step: (
      text: string | null,
      state?: Pick<Recorded, 'confirmations' | 'preserved'>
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
      const result = await step(recorded.text, recorded)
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
  const noted = (
    botId: string,
    by: BotMemoryAuthor,
    made: BotMemoryChange,
    snapshot?: { before: string; after: string }
  ): void => {
    const delta = snapshot && locatedChange(snapshot.before, snapshot.after, made)
    void history.append(
      botId,
      by,
      made,
      delta
        ? { file: delta, record: delta, forget: false, confirmation: false, session }
        : undefined
    )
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
    make: (file: string, record: string | null, readable?: boolean) => Request | Promise<Request>,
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
          const asked = await make(base, text, current !== null)
          signal?.throwIfAborted()
          const next = asked.undo?.file ?? applyBotMemoryChange(base, asked)
          const recorded =
            asked.undo?.record ?? (text === null ? next : applyBotMemoryChange(text, asked))
          unreadable = current === null
          const diff = asked.undo ? undoChange : botMemoryChange
          const fromFile = diff(base, next)
          await beforeWrite?.(fromFile)
          signal?.throwIfAborted()
          const wrote =
            current === null
              ? (asked.undo && !next) || (await fs.writeText(path, next, { exclusive: true }))
              : next === current || (await fs.replaceText(path, current, next))
          if (wrote) {
            const fromRecord = diff(text ?? base, recorded)
            const editor = asked.editorBefore
            const fileEffect = editor === undefined ? fromFile : changeOfBoth(fromFile, asked)
            made = changeOfBoth(fileEffect, fromRecord)
            if (owner && bots.get(botId) === owner && !isEmptyBotMemoryChange(made)) {
              const effects: MemoryEffects = {
                file: locatedChange(editor ?? base, next, fileEffect),
                record: locatedChange(text ?? base, recorded, fromRecord),
                session,
                forget: !!asked.forget,
                confirmation: !!asked.confirmation
              }
              void history.append(botId, by, made, effects)
              for (const line of made.removed) {
                const key = botMemoryLineKey(line)
                if (key !== null) {
                  owner.confirmations.delete(key)
                }
                owner.preserved.delete(line.line)
              }
              if (asked.confirmation) {
                for (const line of fromRecord.added) {
                  const key = botMemoryLineKey(line)
                  if (key !== null) {
                    owner.confirmations.set(key, line)
                  }
                }
              }
              if (asked.undo && made.removed.length) {
                const keys = new Set(made.removed.map(botMemoryLineKey))
                for (const line of botMemoryChange('', next).added) {
                  if (keys.has(botMemoryLineKey(line))) {
                    owner.preserved.add(line.line)
                  }
                }
              }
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
    history: (botId: string) => history.list(botId),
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
        forget: true,
        added: [],
        removed: [file, record ?? ''].flatMap(
          (text) => botMemoryChange(text, dropBotMemoryFact(text, fact).text).removed
        )
      }))
      return made.removed.length > 0
    },
    /** Puts back what history row `id` changed, leaving alone any fact a later change touched or
     *  that is gone; false when nothing was left to undo. */
    undo: async (botId: string, folder: string, id: string): Promise<boolean> => {
      const made = await change(
        botId,
        folder,
        { kind: 'undo', of: id },
        async (file, record, readable) => {
          // Read on the bot's queue, so the changes queued ahead of this Undo count as later.
          const rows = await history.list(botId)
          const index = rows.findIndex((entry) => entry.id === id)
          const row = rows[index]
          if (!row?.undoable) {
            throw new Error('This change can’t be undone.')
          }
          const subsequent = rows.slice(0, index).filter(({ by }) => by.kind !== 'kept')
          const changedSince = (side: 'file' | 'record') =>
            new Set(
              subsequent.flatMap((entry) => {
                const { added, removed } =
                  entry.effects && !entry.effects.forget ? entry.effects[side] : entry.change
                return [...added, ...removed].map(botMemoryLineKey)
              })
            )
          const laterFile = changedSince('file')
          const laterRecord = changedSince('record')
          const effects = row.effects
          if (!effects && row.by.kind === 'undo') {
            throw new Error('This older Undo does not identify the affected memory copies.')
          }
          // A confirmation only owns a file line if a later turn actually had to put it back.
          const filled =
            effects?.confirmation &&
            rows
              .slice(0, index)
              .some(
                (laterRow) =>
                  laterRow.by.kind === 'kept' &&
                  laterRow.change.added.some((line) =>
                    effects.record.added.some((original) => original.line === line.line)
                  )
              )
          const fileChange = filled ? effects.record : (effects?.file ?? row.change)
          const recordChange = effects?.record ?? row.change
          // After restart the baseline came from disk. A record-only addition has expired.
          const expired =
            effects &&
            effects.session !== session &&
            isEmptyBotMemoryChange(fileChange) &&
            recordChange.added.length > 0
          const restored = expired
            ? (record ?? file)
            : reverseSide(record ?? file, recordChange, laterRecord, !effects)
          let next = reverseSide(file, fileChange, laterFile, !effects)
          if (effects?.forget && readable) {
            const originallyInFile = new Set(fileChange.removed.map(botMemoryLineKey))
            const cancelled = effects.record.removed.filter(
              (line) =>
                !originallyInFile.has(botMemoryLineKey(line)) &&
                !laterFile.has(botMemoryLineKey(line)) &&
                !laterRecord.has(botMemoryLineKey(line))
            )
            next = restoreLines(next, cancelled)
          }
          return { ...NO_CHANGE, undo: { file: next, record: restored } }
        }
      )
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
  keepOut?: (added: string[]) => Promise<string[]>,
  state?: Pick<Recorded, 'confirmations' | 'preserved'>
): Promise<{ text: string; kept: BotMemoryChange } | null> {
  const path = join(folder, 'MEMORY.md')
  for (let attempt = 0; attempt < REWRITE_ATTEMPTS; attempt += 1) {
    const current = await fs.readText(path)
    if (current === null) {
      return null
    }
    const lost = botMemoryChange(before, current).removed
    let restored: string
    try {
      restored = restoreLines(current, locateLines(before, lost))
    } catch (error) {
      if (!(error instanceof UncertainMemoryPosition)) {
        throw error
      }
      console.warn('[bots] memory section ambiguous; will retry')
      return null
    }
    const fresh = botMemoryChange(before, restored).added
    const protectedKeys = new Set(
      fresh.filter((entry) => state?.preserved.has(entry.line)).map(botMemoryLineKey)
    )
    const candidates = fresh.filter((entry) => !protectedKeys.has(botMemoryLineKey(entry)))
    const out =
      keepOut && candidates.length > 0 ? await keepOut(candidates.map(({ line }) => line)) : []
    const kept = applyBotMemoryChange(restored, {
      added: [],
      removed: out.map((line) => ({ line, after: null }))
    })
    const present = state?.confirmations.size ? botMemoryFactKeys(current) : null
    const confirmed = [...(state?.confirmations.values() ?? [])].filter((line) =>
      present?.has(botMemoryLineKey(line) ?? '')
    )
    const trusted = applyBotMemoryChange(before, { added: [], removed: confirmed })
    const added = fresh.length > out.length || confirmed.length > 0
    const tagged = tagBotMemoryChanges(trusted, kept, added ? await label() : null)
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
