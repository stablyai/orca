import { join } from 'node:path'
import {
  applyBotMemoryChange,
  type BotMemoryChange,
  botMemoryChange,
  tagBotMemoryChanges
} from '../../shared/bot-memory-lines'
import {
  applyExactBotMemoryChange,
  exactBotMemoryChange,
  removeBotMemoryRows
} from '../../shared/bot-memory-exact-lines'
import type { BotHomeFilesystem } from './bot-home'

const REWRITE_ATTEMPTS = 3

export type BotMemoryTurnKeepOut = {
  words: (added: string[]) => Promise<string[]>
  exact: ReadonlySet<string>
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
  keepOut?: BotMemoryTurnKeepOut
): Promise<{ text: string; kept: BotMemoryChange } | null> {
  const path = join(folder, 'MEMORY.md')
  const exactKeepOut = keepOut?.exact.size ? keepOut.exact : undefined
  for (let attempt = 0; attempt < REWRITE_ATTEMPTS; attempt += 1) {
    const current = await fs.readText(path)
    if (current === null) {
      return null
    }
    // Raw occurrence differences still see a copied line when a same-word sibling remains.
    const exactAdded = keepOut?.exact.size ? exactBotMemoryChange(before, current).added : []
    const exactOut = exactAdded.filter(({ line }) => keepOut?.exact.has(line))
    const filtered =
      exactOut.length > 0
        ? applyExactBotMemoryChange(current, { match: 'exact-line', added: [], removed: exactOut })
        : current
    const lost = botMemoryChange(before, filtered).removed
    const restored = applyBotMemoryChange(filtered, { added: lost, removed: [] })
    const fresh = botMemoryChange(before, restored).added
    const out =
      keepOut && fresh.length > 0 ? await keepOut.words(fresh.map(({ line }) => line)) : []
    let kept = applyBotMemoryChange(restored, {
      added: [],
      removed: out.map((line) => ({ line, after: null }))
    })
    const added = fresh.length > out.length
    const source = added ? await label() : null
    let tagged = tagBotMemoryChanges(before, kept, source, exactKeepOut)
    const normalizedOut = exactKeepOut
      ? exactBotMemoryChange(before, tagged).added.filter(({ line }) => exactKeepOut.has(line))
      : []
    if (normalizedOut.length > 0) {
      // Remove the original rows, so kept history never claims unrelated source-tag edits.
      kept = removeBotMemoryRows(
        kept,
        new Set(normalizedOut.flatMap(({ exact }) => (exact ? [exact.row] : [])))
      )
      kept = applyBotMemoryChange(kept, {
        added: botMemoryChange(before, kept).removed,
        removed: []
      })
      tagged = tagBotMemoryChanges(before, kept, source, exactKeepOut)
    }
    const keptChange =
      exactOut.length > 0 || normalizedOut.length > 0
        ? exactBotMemoryChange(current, kept, tagged)
        : botMemoryChange(current, kept)
    if (tagged === current || (await fs.replaceText(path, current, tagged))) {
      return { text: tagged, kept: keptChange }
    }
  }
  return null
}
