import { translate } from '../../../i18n/mobile-i18n'
import { buildMobileDiffChanges, type MobileDiffChange } from './mobile-diff-line-changes'

export type MobileDiffLineKind = 'context' | 'add' | 'delete' | 'no-final-newline'

export type MobileDiffLine = {
  kind: MobileDiffLineKind
  text: string
  oldLineNumber?: number
  newLineNumber?: number
}

const MAX_DIFF_CELLS = 200_000
const MAX_MOBILE_DIFF_LINES = 20_000

export function buildMobileDiffLines(
  originalContent: string,
  modifiedContent: string,
  options?: { ignoreTrimWhitespace?: boolean }
): { lines: MobileDiffLine[]; truncated: boolean } {
  // Git counts lines by LF only, so a lone CR ends a line only when neither side has LF.
  const newline = originalContent.includes('\n') || modifiedContent.includes('\n') ? '\n' : '\r'
  const originalLines = splitContentLines(originalContent, newline)
  const modifiedLines = splitContentLines(modifiedContent, newline)
  // Desktop's diff hides leading/trailing-whitespace-only edits unless whitespace is shown.
  const originalKeys = options?.ignoreTrimWhitespace
    ? originalLines.map(trimDiffKey)
    : originalLines
  const modifiedKeys = options?.ignoreTrimWhitespace
    ? modifiedLines.map(trimDiffKey)
    : modifiedLines
  // Trim identical leading and trailing lines before sizing or filling the DP table.
  let prefix = 0
  const minLen = Math.min(originalKeys.length, modifiedKeys.length)
  while (prefix < minLen && originalKeys[prefix] === modifiedKeys[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < minLen - prefix &&
    originalKeys[originalKeys.length - 1 - suffix] ===
      modifiedKeys[modifiedKeys.length - 1 - suffix]
  ) {
    suffix += 1
  }
  const midOrig = originalKeys.slice(prefix, originalKeys.length - suffix)
  const midMod = modifiedKeys.slice(prefix, modifiedKeys.length - suffix)
  const changes = wrapTrimmedDiffChanges(
    prefix,
    suffix,
    midOrig.length === 0 && midMod.length === 0
      ? []
      : (midOrig.length + 1) * (midMod.length + 1) <= MAX_DIFF_CELLS
        ? buildLcsDiffChanges(midOrig, midMod)
        : buildMobileDiffChanges(midOrig, midMod)
  )
  const lines = buildChangeDiffLines(changes, originalLines, modifiedLines)

  const truncated = lines.length > MAX_MOBILE_DIFF_LINES
  if (truncated) {
    // A newline marker can follow the extra row.
    lines.length = MAX_MOBILE_DIFF_LINES + 1
    // The file tab has no truncation footer, so the marker row is its only notice.
    lines[MAX_MOBILE_DIFF_LINES] = {
      kind: 'context',
      text: translate(
        'sourceControl.diff.truncatedPreview',
        '... diff truncated for mobile preview ...'
      )
    }
  }
  return { lines, truncated }
}

function* wrapTrimmedDiffChanges(
  prefix: number,
  suffix: number,
  middle: Iterable<MobileDiffChange>
): Generator<MobileDiffChange> {
  if (prefix > 0) {
    yield { count: prefix, added: false, removed: false }
  }
  yield* middle
  if (suffix > 0) {
    yield { count: suffix, added: false, removed: false }
  }
}

function splitContentLines(content: string, newline: '\n' | '\r'): string[] {
  if (content.length === 0) {
    return []
  }
  // NUL ends a last line that lacks a newline so it never matches one that has it; text diffs hold no NUL.
  const lines = content.includes('\r\n') ? content.split(/\r?\n/) : content.split(newline)
  if (content.endsWith(newline)) {
    lines.pop()
  } else {
    lines[lines.length - 1] += '\0'
  }
  return lines
}

function trimDiffKey(line: string): string {
  return line.endsWith('\0') ? `${line.slice(0, -1).trim()}\0` : line.trim()
}

// Keys are the lines compared for equality; the lines themselves are what the diff shows.
function* buildLcsDiffChanges(
  originalKeys: string[],
  modifiedKeys: string[]
): Generator<MobileDiffChange> {
  const rowWidth = modifiedKeys.length + 1
  // MAX_DIFF_CELLS bounds the shorter side and thus every LCS score to 446.
  const dp = new Uint16Array((originalKeys.length + 1) * rowWidth)
  for (let i = originalKeys.length - 1; i >= 0; i -= 1) {
    for (let j = modifiedKeys.length - 1; j >= 0; j -= 1) {
      dp[i * rowWidth + j] =
        originalKeys[i] === modifiedKeys[j]
          ? dp[(i + 1) * rowWidth + j + 1] + 1
          : Math.max(dp[(i + 1) * rowWidth + j], dp[i * rowWidth + j + 1])
    }
  }

  let originalIndex = 0
  let modifiedIndex = 0
  while (originalIndex < originalKeys.length && modifiedIndex < modifiedKeys.length) {
    if (originalKeys[originalIndex] === modifiedKeys[modifiedIndex]) {
      yield { count: 1, added: false, removed: false }
      originalIndex += 1
      modifiedIndex += 1
    } else if (
      dp[(originalIndex + 1) * rowWidth + modifiedIndex] >=
      dp[originalIndex * rowWidth + modifiedIndex + 1]
    ) {
      yield { count: 1, added: false, removed: true }
      originalIndex += 1
    } else {
      yield { count: 1, added: true, removed: false }
      modifiedIndex += 1
    }
  }

  if (originalIndex < originalKeys.length) {
    yield { count: originalKeys.length - originalIndex, added: false, removed: true }
  }
  if (modifiedIndex < modifiedKeys.length) {
    yield { count: modifiedKeys.length - modifiedIndex, added: true, removed: false }
  }
}

function buildChangeDiffLines(
  changes: Iterable<MobileDiffChange>,
  originalLines: string[],
  modifiedLines: string[]
): MobileDiffLine[] {
  const lines: MobileDiffLine[] = []
  let originalIndex = 0
  let modifiedIndex = 0
  for (const change of changes) {
    for (let i = 0; i < change.count; i += 1) {
      let line: MobileDiffLine
      if (change.removed) {
        line = {
          kind: 'delete',
          text: originalLines[originalIndex] ?? '',
          oldLineNumber: originalIndex + 1
        }
        originalIndex += 1
      } else if (change.added) {
        line = {
          kind: 'add',
          text: modifiedLines[modifiedIndex] ?? '',
          newLineNumber: modifiedIndex + 1
        }
        modifiedIndex += 1
      } else {
        line = {
          kind: 'context',
          text: modifiedLines[modifiedIndex] ?? '',
          oldLineNumber: originalIndex + 1,
          newLineNumber: modifiedIndex + 1
        }
        originalIndex += 1
        modifiedIndex += 1
      }
      const unterminated = line.text.endsWith('\0')
      if (unterminated) {
        line.text = line.text.slice(0, -1)
      }
      lines.push(line)
      // Renderers own the marker's copy so the shared diff chunk stays small.
      if (unterminated && line.kind !== 'context') {
        lines.push({ kind: 'no-final-newline', text: '' })
      }
      // One extra row distinguishes an exact fit from a truncated preview.
      if (lines.length > MAX_MOBILE_DIFF_LINES) {
        return lines
      }
    }
  }
  return lines
}
