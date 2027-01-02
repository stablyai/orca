// A tidy-up's prompt numbers MEMORY.md's facts, and its draft names a fact by that number alone, so a
// long line is never typed out again. Each number is one line, used once; anything else is refused.
import { parseBotMemoryFacts } from '#shared/bot-memory-lines'

// Models leave the brackets off now and then, or put marks or several numbers in one line.
const NAMED_LINE = /^\s*(?:(?:[-*]\s+)?[*_`]*\[L(\d+)\b\]?|L(\d+)\b)(.*)/

/** MEMORY.md with `[L<line>] ` before each fact; headings and code blocks have no number. */
export function numberedMemory(memory: string): string {
  const facts = new Set(parseBotMemoryFacts(memory).map(({ line }) => line))
  return memory
    .split(/\r?\n/)
    .map((line, at) => (facts.has(at) ? `[L${at + 1}] ${line}` : line))
    .join('\n')
}

/** Puts the facts of `memory` where a draft's lines name them. `refused` once a number is unknown,
 *  used before, or has text beside it. */
export function namedLines(memory: string): {
  whole: (line: string) => string
  refused: () => boolean
} {
  const rows = memory.split(/\r?\n/).map((row) => row.trimEnd())
  const unused = new Set(parseBotMemoryFacts(memory).map(({ line }) => line))
  let refused = false
  return {
    whole: (line) => {
      const [, boxed, bare, beside = ''] = NAMED_LINE.exec(line) ?? []
      const number = boxed ?? bare
      // A line MEMORY.md has may itself start like one.
      if (number === undefined || (beside.trim() !== '' && rows.includes(line.trimEnd()))) {
        return line
      }
      const at = Number(number) - 1
      refused ||= beside.trim() !== '' || !unused.delete(at)
      return refused ? '' : rows[at]
    },
    refused: () => refused
  }
}
