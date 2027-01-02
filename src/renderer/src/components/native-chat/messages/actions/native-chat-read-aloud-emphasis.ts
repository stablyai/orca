/** Strips matched emphasis markers and horizontal rules from Read Aloud speech text. */

const WHITESPACE_CHAR = /\s/
const PUNCTUATION_CHAR = /[\p{P}\p{S}]/u

/** Placeholder delimiters stand for stashed code or escapes, which count as punctuation here. */
function isPunctuationChar(char: string | undefined): boolean {
  if (char === undefined) {
    return false
  }
  return char === '\uE000' || char === '\uE001' || PUNCTUATION_CHAR.test(char)
}

type DelimiterRun = {
  start: number
  end: number
  char: string
  canOpen: boolean
  canClose: boolean
}

/**
 * Remove matched emphasis and strikethrough delimiters (`*`, `_`, `~` runs) while keeping literal
 * operators and unmatched runs (`2 * 3`, `FOO__BAR`, a lone `*`). Flanking follows the CommonMark
 * rules; runs are paired on a stack in one linear pass.
 */
function stripEmphasisBlock(text: string): string {
  const runs: DelimiterRun[] = []
  let index = 0
  while (index < text.length) {
    const char = text[index]
    if (char !== '*' && char !== '_' && char !== '~') {
      index += 1
      continue
    }
    let end = index + 1
    while (end < text.length && text[end] === char) {
      end += 1
    }
    const before = index > 0 ? text[index - 1] : undefined
    const after = end < text.length ? text[end] : undefined
    const beforeWhitespace = before === undefined || WHITESPACE_CHAR.test(before)
    const afterWhitespace = after === undefined || WHITESPACE_CHAR.test(after)
    const beforePunct = !beforeWhitespace && isPunctuationChar(before)
    const afterPunct = !afterWhitespace && isPunctuationChar(after)
    const leftFlanking = !afterWhitespace && (!afterPunct || beforeWhitespace || beforePunct)
    const rightFlanking = !beforeWhitespace && (!beforePunct || afterWhitespace || afterPunct)
    let canOpen: boolean
    let canClose: boolean
    if (char === '_') {
      canOpen = leftFlanking && (!rightFlanking || beforePunct)
      canClose = rightFlanking && (!leftFlanking || afterPunct)
    } else {
      canOpen = leftFlanking
      canClose = rightFlanking
    }
    // Native chat renders only `~~double~~` strikethrough, so single and longer tilde runs stay text.
    if (char === '~' && end - index !== 2) {
      canOpen = false
      canClose = false
    }
    runs.push({ start: index, end, char, canOpen, canClose })
    index = end
  }
  const count = runs.length
  // Characters consumed as a closer come off the left of a run, as an opener off the right; a run
  // can be consumed in parts, so `***bold** italic*` reuses the leftover `*` as a new opener.
  const leftUsed = new Int32Array(count)
  const rightUsed = new Int32Array(count)
  const onStack = new Uint8Array(count)
  const listed = new Uint8Array(count)
  const stackPos = new Int32Array(count)
  const stack: number[] = []
  // Active openers grouped by (character, length % 3, canClose): at most six classes per character,
  // so the nearest compatible opener is found among at most six list tops instead of scanning the
  // stack. Each run stays in one list; entries are dropped lazily once `onStack` clears.
  const openers = new Map<string, number[]>()
  const remaining = (runIndex: number): number =>
    runs[runIndex].end - runs[runIndex].start - leftUsed[runIndex] - rightUsed[runIndex]
  const activate = (runIndex: number): void => {
    stackPos[runIndex] = stack.length
    stack.push(runIndex)
    onStack[runIndex] = 1
    if (listed[runIndex] === 0) {
      listed[runIndex] = 1
      const run = runs[runIndex]
      const key = `${run.char}${(run.end - run.start) % 3}${run.canClose ? 1 : 0}`
      const list = openers.get(key)
      if (list === undefined) {
        openers.set(key, [runIndex])
      } else {
        list.push(runIndex)
      }
    }
  }
  for (let runIndex = 0; runIndex < count; runIndex += 1) {
    const run = runs[runIndex]
    const runMod = (run.end - run.start) % 3
    if (run.canClose) {
      while (remaining(runIndex) > 0) {
        let openerIndex = -1
        for (let lengthMod = 0; lengthMod < 3; lengthMod += 1) {
          // GFM strikethrough only pairs equal-length tilde runs (lengths 1 and 2 have distinct mods).
          if (run.char === '~' && lengthMod !== runMod) {
            continue
          }
          for (let flag = 0; flag < 2; flag += 1) {
            // CommonMark rule of three: when either delimiter can both open and close, the original
            // run lengths may not sum to a multiple of three unless both lengths are multiples of
            // three.
            if (
              (flag === 1 || run.canOpen) &&
              (lengthMod + runMod) % 3 === 0 &&
              !(lengthMod === 0 && runMod === 0)
            ) {
              continue
            }
            const list = openers.get(`${run.char}${lengthMod}${flag}`)
            if (list === undefined) {
              continue
            }
            let top = list.at(-1)
            while (top !== undefined && onStack[top] === 0) {
              listed[list.pop() as number] = 0
              top = list.at(-1)
            }
            if (top !== undefined && top > openerIndex) {
              openerIndex = top
            }
          }
        }
        if (openerIndex === -1) {
          break
        }
        const used = Math.min(remaining(openerIndex), remaining(runIndex))
        rightUsed[openerIndex] += used
        leftUsed[runIndex] += used
        // Openers between the matched one and the closer are discarded and stay literal; the
        // matched opener stays on the stack only while it has delimiters left.
        const position = stackPos[openerIndex]
        for (let slot = stack.length - 1; slot >= position; slot -= 1) {
          onStack[stack[slot]] = 0
        }
        stack.length = position
        if (remaining(openerIndex) > 0) {
          activate(openerIndex)
        }
      }
    }
    if (run.canOpen && remaining(runIndex) > 0) {
      activate(runIndex)
    }
  }
  let result = ''
  let cursor = 0
  for (let runIndex = 0; runIndex < count; runIndex += 1) {
    const run = runs[runIndex]
    result += text.slice(cursor, run.start)
    result += text.slice(run.start + leftUsed[runIndex], run.end - rightUsed[runIndex])
    cursor = run.end
  }
  return result + text.slice(cursor)
}

/** Emphasis cannot cross a blank line, so each paragraph block is paired on its own. */
export function stripEmphasis(text: string): string {
  const parts = text.split(/(\n[ \t]*\n)/)
  for (let index = 0; index < parts.length; index += 2) {
    parts[index] = stripEmphasisBlock(parts[index])
  }
  return parts.join('')
}

/** Blank out horizontal rule lines one line at a time, linearly (`* * *` counts too). */
export function stripHorizontalRules(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      /^[ \t]*(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line) ? ' ' : line
    )
    .join('\n')
}
