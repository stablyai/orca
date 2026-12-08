const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/

function parseFenceOpen(line: string): { char: '`' | '~'; length: number } | null {
  const match = FENCE_OPEN_RE.exec(line)
  if (!match) {
    return null
  }
  const marker = match[1]
  const info = match[2] ?? ''
  const char = marker[0] as '`' | '~'
  if (char === '`' && info.includes('`')) {
    return null
  }
  return { char, length: marker.length }
}

function isFenceClose(line: string, char: '`' | '~', minLength: number): boolean {
  const trimmed = line.replace(/^[ ]{0,3}/, '')
  if (trimmed.length < minLength) {
    return false
  }
  let count = 0
  while (count < trimmed.length && trimmed[count] === char) {
    count += 1
  }
  return count >= minLength && /^[ \t]*$/.test(trimmed.slice(count))
}

type FenceState = { char: '`' | '~'; length: number }

function updateHtmlCommentState(line: string, inComment: boolean): boolean {
  let active = inComment
  let index = 0
  while (index < line.length) {
    if (active) {
      const closeIndex = line.indexOf('-->', index)
      if (closeIndex === -1) {
        return true
      }
      active = false
      index = closeIndex + 3
    } else {
      const openIndex = line.indexOf('<!--', index)
      if (openIndex === -1) {
        return false
      }
      active = true
      index = openIndex + 4
    }
  }
  return active
}

function scanCanonicalForImport(
  trimmedCanonical: string,
  importBlock: string
): { found: boolean; unclosedFence: FenceState | null } {
  const canonicalLines = trimmedCanonical.split(/\r?\n/)
  const importLines = importBlock.split(/\r?\n/)
  let activeFence: FenceState | null = null
  let inHtmlComment = false

  for (let i = 0; i < canonicalLines.length; i += 1) {
    const line = canonicalLines[i]
    if (activeFence !== null) {
      if (isFenceClose(line, activeFence.char, activeFence.length)) {
        activeFence = null
      }
      continue
    }

    if (inHtmlComment) {
      inHtmlComment = updateHtmlCommentState(line, true)
      continue
    }

    const opened = parseFenceOpen(line)
    if (opened !== null) {
      activeFence = opened
      continue
    }

    const hasBoundaryBefore = i === 0 || canonicalLines[i - 1].trim() === ''
    const endIndex = i + importLines.length
    const hasBoundaryAfter =
      endIndex === canonicalLines.length ||
      (endIndex < canonicalLines.length && canonicalLines[endIndex].trim() === '')

    if (
      hasBoundaryBefore &&
      hasBoundaryAfter &&
      endIndex <= canonicalLines.length &&
      importLines.every((expected, offset) => canonicalLines[i + offset] === expected)
    ) {
      return { found: true, unclosedFence: null }
    }

    inHtmlComment = updateHtmlCommentState(line, false)
  }

  return { found: false, unclosedFence: activeFence }
}

export function mergeImportedRules(
  existingCanonical: string,
  importedContent: string,
  sourceLabel: string
): string {
  const trimmedImport = importedContent.trim()
  if (!trimmedImport) {
    return existingCanonical
  }
  const trimmedCanonical = existingCanonical.trim()
  if (!trimmedCanonical) {
    return `${trimmedImport}\n`
  }
  if (trimmedCanonical === trimmedImport) {
    return existingCanonical
  }
  const importBlock = `<!-- Imported from ${sourceLabel} -->\n${trimmedImport}`
  const scan = scanCanonicalForImport(trimmedCanonical, importBlock)
  if (scan.found) {
    return existingCanonical
  }
  if (scan.unclosedFence !== null) {
    const closingFence = scan.unclosedFence.char.repeat(scan.unclosedFence.length)
    return `${trimmedCanonical}\n${closingFence}\n\n${importBlock}\n`
  }
  return `${trimmedCanonical}\n\n${importBlock}\n`
}
