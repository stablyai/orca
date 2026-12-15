// Choose fence longer than every contained backtick run; fixed triple fence would turn inner code into paragraphs. Reader preserves chosen opening width.

/** Longer than the longest backtick run inside, with the minimum chosen by block or inline syntax. */
export function codeFenceFor(code: string, minimumLength = 3): string {
  let longest = 0
  let longRun: RegExp | undefined
  let start = code.indexOf('`')
  while (start !== -1) {
    let end = start + 1
    if (code.charCodeAt(end) === 96) {
      longRun ??= /`+/y
      longRun.lastIndex = end
      if (longRun.test(code)) {
        end = longRun.lastIndex
      }
    }
    longest = Math.max(longest, end - start)
    start = code.indexOf('`', end)
  }
  return '`'.repeat(Math.max(minimumLength, longest + 1))
}

/** The run a line opens a block with, its indent, and the language it names, or null when it opens none. */
export function openingFence(
  line: string
): { fence: string; indent: number; language: string } | null {
  // A backtick fence's info string may not hold a backtick; a tilde fence's may.
  const match = line.match(/^( {0,3})(`{3,}(?=[^`]*$)|~{3,})([\s\S]*)$/)
  return match ? { fence: match[2]!, indent: match[1]!.length, language: match[3]!.trim() } : null
}

/** Only a bare run of the opening character, at least as long, closes the block it opened. */
export function closesFence(line: string, fence: string): boolean {
  const run = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/)?.[1]
  return run !== undefined && run[0] === fence[0] && run.length >= fence.length
}

// Text lines the reader would open a ~~~ fence on encode their third tilde, so a leading `~~` strike delimiter still pairs.
// Backtick runs encode whole: a backtick fence opens only when no later backtick on the line closes an info string.
export function escapeFenceLikeLines(markdown: string): string {
  return markdown
    .replace(/^( {0,3}~~)~/gm, '$1&#126;')
    .replace(
      /^( {0,3})(`{3,})(?=[^`\r\n]*\r?$)/gm,
      (_, indent: string, run: string) => `${indent}${'&#96;'.repeat(run.length)}`
    )
}
