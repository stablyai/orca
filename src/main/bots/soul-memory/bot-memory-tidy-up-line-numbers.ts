// A tidy-up's prompt numbers MEMORY.md's facts, and its draft names a fact by that number alone, so a
// long line is never typed out again. Each number is one line, used once; anything else is refused.
import { parseBotMemoryFacts } from '#shared/bot-memory-lines'

// Models leave the brackets off now and then; a line that is only `L12` can mean nothing else.
const NAMED_LINE = /^\s*(?:[-*]\s+)?(?:\[L(\d+)\](.*)|L(\d+)\s*$)/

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
  const rows = memory.split(/\r?\n/)
  const unused = new Set(parseBotMemoryFacts(memory).map(({ line }) => line))
  let refused = false
  return {
    whole: (line) => {
      const [, boxed, beside = '', bare] = NAMED_LINE.exec(line) ?? []
      const number = boxed ?? bare
      if (number === undefined) {
        return line
      }
      const at = Number(number) - 1
      refused ||= beside.trim() !== '' || !unused.delete(at)
      return rows[at] ?? ''
    },
    refused: () => refused
  }
}
