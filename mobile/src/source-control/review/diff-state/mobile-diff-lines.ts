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
  const originalLines = splitContentLines(originalContent)
  const modifiedLines = splitContentLines(modifiedContent)
  const originalUnterminated = originalLines.length > 0 && !originalContent.endsWith('\n')
  const modifiedUnterminated = modifiedLines.length > 0 && !modifiedContent.endsWith('\n')
  // Desktop's diff hides leading/trailing-whitespace-only edits unless whitespace is shown.
  const originalKeys = options?.ignoreTrimWhitespace
    ? originalLines.map((line) => line.trim())
    : originalLines
  const modifiedKeys = options?.ignoreTrimWhitespace
    ? modifiedLines.map((line) => line.trim())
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
  const lines = buildChangeDiffLines(
    changes,
    originalLines,
    modifiedLines,
    originalUnterminated,
    modifiedUnterminated
  )

  const truncated = lines.length > MAX_MOBILE_DIFF_LINES
  if (truncated) {
    // A replaced last line can push its newline markers past the extra row.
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

function splitContentLines(content: string): string[] {
  if (content.length === 0) {
    return []
  }
  const lines = content.split(/\r?\n/)
  if (content.endsWith('\n')) {
    lines.pop()
  }
  return lines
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
  modifiedLines: string[],
  originalUnterminated: boolean,
  modifiedUnterminated: boolean
): MobileDiffLine[] {
  const lines: MobileDiffLine[] = []
  let originalIndex = 0
  let modifiedIndex = 0
  const pushNewlineMarker = (): void => {
    lines.push({
      kind: 'no-final-newline',
      text: translate('sourceControl.diff.noFinalNewline', 'No newline at end of file')
    })
  }
  const pushDelete = (): void => {
    lines.push({
      kind: 'delete',
      text: originalLines[originalIndex] ?? '',
      oldLineNumber: originalIndex + 1
    })
    originalIndex += 1
    if (originalUnterminated && originalIndex === originalLines.length) {
      pushNewlineMarker()
    }
  }
  const pushAdd = (): void => {
    lines.push({
      kind: 'add',
      text: modifiedLines[modifiedIndex] ?? '',
      newLineNumber: modifiedIndex + 1
    })
    modifiedIndex += 1
    if (modifiedUnterminated && modifiedIndex === modifiedLines.length) {
      pushNewlineMarker()
    }
  }
  let pendingLastAdd = false
  for (const change of changes) {
    for (let i = 0; i < change.count; i += 1) {
      if (change.removed) {
        pushDelete()
      } else if (change.added) {
        pushAdd()
      } else if (
        modifiedIndex === modifiedLines.length - 1 &&
        modifiedUnterminated !==
          (originalUnterminated && originalIndex === originalLines.length - 1)
      ) {
        // The last line's terminator differs: show it as replaced, adding after any trailing deletes.
        pushDelete()
        pendingLastAdd = true
      } else {
        lines.push({
          kind: 'context',
          text: modifiedLines[modifiedIndex] ?? '',
          oldLineNumber: originalIndex + 1,
          newLineNumber: modifiedIndex + 1
        })
        originalIndex += 1
        modifiedIndex += 1
      }
      // One extra row distinguishes an exact fit from a truncated preview.
      if (lines.length > MAX_MOBILE_DIFF_LINES) {
        return lines
      }
    }
  }
  if (pendingLastAdd) {
    pushAdd()
  }
  return lines
}
