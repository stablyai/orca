/** Maps each backtick run's start to its code span's end: the next run of the same length. */
export function codeSpanEnds(text: string): Map<number, number> {
  // Indexed up front so a run with no closer costs one step, not a rescan.
  const ends = new Map<number, number>()
  const nextRunByLength = new Map<number, number>()
  for (const run of [...text.matchAll(/`+/g)].toReversed()) {
    const length = run[0].length
    const next = nextRunByLength.get(length)
    if (next !== undefined) {
      ends.set(run.index, next + length)
    }
    // Why: an escaped first backtick leaves the rest of the run to open a shorter span one index later.
    const shorter = nextRunByLength.get(length - 1)
    if (shorter !== undefined) {
      ends.set(run.index + 1, shorter + length - 1)
    }
    nextRunByLength.set(length, run.index)
  }
  return ends
}

/** CommonMark strips one space at each end, except when the entire code span is spaces. */
export function normalizeCodeSpanText(content: string): string {
  return content.startsWith(' ') && content.endsWith(' ') && /[^ ]/.test(content)
    ? content.slice(1, -1)
    : content
}
