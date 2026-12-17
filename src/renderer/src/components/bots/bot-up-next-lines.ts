// A suggestion the owner started or dismissed stays as one line until they leave the section.
import type { Suggestion } from '../../../../shared/bots/bot-look-around'

export type SuggestionLine = 'drafted' | 'dismissed'

export type SuggestionLines = {
  /** The list as it was at the first line, so no row moves under the pointer. */
  list: readonly Suggestion[]
  kinds: ReadonlyMap<string, SuggestionLine>
}

/** `kind` null takes the suggestion's line back (Undo). */
export function withSuggestionLine(
  lines: SuggestionLines | null,
  list: readonly Suggestion[],
  id: string,
  kind: SuggestionLine | null
): SuggestionLines | null {
  const kinds = new Map(lines?.kinds)
  if (kind) {
    kinds.set(id, kind)
  } else {
    kinds.delete(id)
  }
  return kinds.size > 0 ? { list: lines?.list ?? list, kinds } : null
}

/** Sent only as the lines go: the host refuses a dismissed suggestion for 30 days and has no restore. */
export function dismissalsToSend(lines: SuggestionLines | null): string[] {
  return lines ? [...lines.kinds].flatMap(([id, kind]) => (kind === 'dismissed' ? [id] : [])) : []
}

/** The settled suggestions the host still lists, which stay hidden until it drops them; the rest are
 *  released. The same set when none is. */
export function settledStillListed(
  settled: ReadonlySet<string>,
  items: readonly Suggestion[]
): ReadonlySet<string> {
  if (settled.size === 0) {
    return settled
  }
  const kept = items.flatMap((item) => (settled.has(item.id) ? [item.id] : []))
  return kept.length === settled.size ? settled : new Set(kept)
}
