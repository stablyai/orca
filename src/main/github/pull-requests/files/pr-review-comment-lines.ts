const HUNK_HEADER_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/

export function getPRReviewCommentLineNumbersFromPatch(patch: string | undefined): number[] {
  if (!patch) {
    return []
  }

  const lineNumbers: number[] = []
  let nextModifiedLine: number | null = null
  let remainingModifiedLines = 0

  for (const line of patch.split('\n')) {
    const hunk = HUNK_HEADER_RE.exec(line)
    if (hunk) {
      const start = Number(hunk[1])
      const count = hunk[2] === undefined ? 1 : Number(hunk[2])
      nextModifiedLine = Number.isInteger(start) && count > 0 ? start : null
      remainingModifiedLines = count
      continue
    }

    if (nextModifiedLine === null || line.startsWith('\\')) {
      continue
    }

    // Per-file headers precede the hunk; +++ inside a hunk is added content.
    if (line.startsWith('-')) {
      continue
    }

    // A blank context line can lose its leading space; the hunk's count says whether it is still inside.
    if (line.startsWith('+') || line.startsWith(' ') || line === '') {
      lineNumbers.push(nextModifiedLine)
      nextModifiedLine++
      remainingModifiedLines--
      if (remainingModifiedLines <= 0) {
        nextModifiedLine = null
      }
    }
  }

  return lineNumbers
}
