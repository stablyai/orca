export type GitHubPrFileDiffLine = {
  key: string
  kind: 'context' | 'added' | 'removed'
  oldLineNumber?: number
  newLineNumber?: number
  text: string
  noFinalNewline?: boolean
}

export type GitHubPrFileDiffPreview = {
  lines: GitHubPrFileDiffLine[]
  totalLineCount: number
}

type DiffOperation =
  | { kind: 'context'; oldLine: string; newLine: string }
  | { kind: 'removed'; oldLine: string }
  | { kind: 'added'; newLine: string }

const EXACT_DIFF_CELL_LIMIT = 160_000

function splitContentLines(value: string | undefined, separator: RegExp | string): string[] {
  if (!value) {
    return []
  }
  const lines = value.split(separator)
  return lines.at(-1) === '' ? lines.slice(0, -1) : lines
}

function changedLineText(text: string): Pick<GitHubPrFileDiffLine, 'text' | 'noFinalNewline'> {
  return text.endsWith('\n') ? { text: text.slice(0, -1), noFinalNewline: true } : { text }
}

function appendExactLineDiff(
  original: string[],
  modified: string[],
  appendOperation: (operation: DiffOperation) => void
): void {
  const rowWidth = modified.length + 1
  const table = new Uint16Array((original.length + 1) * rowWidth)

  for (let oldIndex = original.length - 1; oldIndex >= 0; oldIndex -= 1) {
    for (let newIndex = modified.length - 1; newIndex >= 0; newIndex -= 1) {
      const cell = oldIndex * rowWidth + newIndex
      if (original[oldIndex] === modified[newIndex]) {
        table[cell] = table[(oldIndex + 1) * rowWidth + newIndex + 1] + 1
      } else {
        table[cell] = Math.max(
          table[(oldIndex + 1) * rowWidth + newIndex],
          table[oldIndex * rowWidth + newIndex + 1]
        )
      }
    }
  }

  let oldIndex = 0
  let newIndex = 0
  while (oldIndex < original.length && newIndex < modified.length) {
    const oldLine = original[oldIndex]
    const newLine = modified[newIndex]
    if (oldLine === newLine) {
      appendOperation({ kind: 'context', oldLine, newLine })
      oldIndex += 1
      newIndex += 1
      continue
    }
    const removeScore = table[(oldIndex + 1) * rowWidth + newIndex]
    const addScore = table[oldIndex * rowWidth + newIndex + 1]
    if (removeScore >= addScore) {
      appendOperation({ kind: 'removed', oldLine })
      oldIndex += 1
    } else {
      appendOperation({ kind: 'added', newLine })
      newIndex += 1
    }
  }
  while (oldIndex < original.length) {
    appendOperation({ kind: 'removed', oldLine: original[oldIndex] })
    oldIndex += 1
  }
  while (newIndex < modified.length) {
    appendOperation({ kind: 'added', newLine: modified[newIndex] })
    newIndex += 1
  }
}

function appendMiddleDiff(
  original: string[],
  modified: string[],
  appendOperation: (operation: DiffOperation) => void
): void {
  if (original.length === 0) {
    for (const newLine of modified) {
      appendOperation({ kind: 'added', newLine })
    }
    return
  }
  if (modified.length === 0) {
    for (const oldLine of original) {
      appendOperation({ kind: 'removed', oldLine })
    }
    return
  }
  if (original.length * modified.length <= EXACT_DIFF_CELL_LIMIT) {
    appendExactLineDiff(original, modified, appendOperation)
    return
  }
  // Stream capped preview rows so large generated files cannot allocate discarded diff rows.
  for (const oldLine of original) {
    appendOperation({ kind: 'removed', oldLine })
  }
  for (const newLine of modified) {
    appendOperation({ kind: 'added', newLine })
  }
}

export function buildGitHubPrFileDiffPreview(
  originalContent: string | undefined,
  modifiedContent: string | undefined,
  maxLines = Number.POSITIVE_INFINITY
): GitHubPrFileDiffPreview {
  // Git counts lines by LF only, so a lone CR ends a line only when neither side has LF.
  const hasLf = originalContent?.includes('\n') || modifiedContent?.includes('\n')
  const separator = hasLf ? /\r?\n/ : '\r'
  const originalLines = splitContentLines(originalContent, separator)
  const modifiedLines = splitContentLines(modifiedContent, separator)
  const newline = hasLf ? '\n' : '\r'
  const originalTerminated = originalContent?.endsWith(newline)
  const modifiedTerminated = modifiedContent?.endsWith(newline)
  if (
    originalLines.length > 0 &&
    originalLines.at(-1) === modifiedLines.at(-1) &&
    originalTerminated !== modifiedTerminated
  ) {
    const unterminated = originalTerminated ? modifiedLines : originalLines
    unterminated[unterminated.length - 1] += '\n'
  }
  let prefixLength = 0
  while (
    prefixLength < originalLines.length &&
    prefixLength < modifiedLines.length &&
    originalLines[prefixLength] === modifiedLines[prefixLength]
  ) {
    prefixLength += 1
  }

  let suffixLength = 0
  while (
    suffixLength < originalLines.length - prefixLength &&
    suffixLength < modifiedLines.length - prefixLength &&
    originalLines[originalLines.length - suffixLength - 1] ===
      modifiedLines[modifiedLines.length - suffixLength - 1]
  ) {
    suffixLength += 1
  }

  const originalMiddle = originalLines.slice(
    prefixLength,
    suffixLength === 0 ? originalLines.length : originalLines.length - suffixLength
  )
  const modifiedMiddle = modifiedLines.slice(
    prefixLength,
    suffixLength === 0 ? modifiedLines.length : modifiedLines.length - suffixLength
  )

  const result: GitHubPrFileDiffLine[] = []
  let oldLineNumber = 1
  let newLineNumber = 1
  let operationIndex = 0
  let totalLineCount = 0
  const normalizedMaxLines = Math.max(0, Math.floor(maxLines))
  function appendOperation(operation: DiffOperation): void {
    const index = operationIndex
    operationIndex += 1
    totalLineCount += 1
    if (operation.kind === 'context') {
      if (result.length < normalizedMaxLines) {
        result.push({
          key: `${index}:context:${oldLineNumber}:${newLineNumber}`,
          kind: 'context',
          oldLineNumber,
          newLineNumber,
          text: operation.newLine
        })
      }
      oldLineNumber += 1
      newLineNumber += 1
      return
    }
    if (operation.kind === 'removed') {
      if (result.length < normalizedMaxLines) {
        result.push({
          key: `${index}:removed:${oldLineNumber}`,
          kind: 'removed',
          oldLineNumber,
          ...changedLineText(operation.oldLine)
        })
      }
      oldLineNumber += 1
      return
    }
    if (result.length < normalizedMaxLines) {
      result.push({
        key: `${index}:added:${newLineNumber}`,
        kind: 'added',
        newLineNumber,
        ...changedLineText(operation.newLine)
      })
    }
    newLineNumber += 1
  }

  for (let i = 0; i < prefixLength; i += 1) {
    const line = originalLines[i] ?? ''
    appendOperation({ kind: 'context', oldLine: line, newLine: line })
  }
  appendMiddleDiff(originalMiddle, modifiedMiddle, appendOperation)
  for (let i = originalLines.length - suffixLength; i < originalLines.length; i += 1) {
    const line = originalLines[i] ?? ''
    appendOperation({ kind: 'context', oldLine: line, newLine: line })
  }

  return { lines: result, totalLineCount }
}
