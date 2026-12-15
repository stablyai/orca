import { flanking, isSpaceCode } from './markdown-emphasis-boundaries'

export type InlineOpenMark = {
  openIdx: number
  delim: string
}

const ENTITY_BODY = /^(?:#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos)$/i

function oddBackslashesBefore(text: string, index: number, start: number): boolean {
  let count = 0
  while (index - 1 - count >= start && text.charCodeAt(index - 1 - count) === 92) {
    count++
  }
  return count % 2 === 1
}

function endsWithEntityReference(text: string, start: number, end: number): boolean {
  let i = end - 2
  while (i >= start) {
    const code = text.charCodeAt(i)
    if (
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      code === 35
    ) {
      i--
      continue
    }
    break
  }
  return i >= start && text.charCodeAt(i) === 38 && ENTITY_BODY.test(text.slice(i + 1, end - 1))
}

// GFM trims trailing sentence punctuation and unmatched closing parens/brackets off a bare URL.
export function trimBareUrlEnd(text: string, start: number, end: number): number {
  let openParen = 0
  let closeParen = 0
  let openBracket = 0
  let closeBracket = 0
  for (let i = start; i < end; i++) {
    const code = text.charCodeAt(i)
    if (code === 40) {
      openParen++
    } else if (code === 41) {
      closeParen++
    } else if (code === 91) {
      openBracket++
    } else if (code === 93) {
      closeBracket++
    }
  }
  while (end > start) {
    const code = text.charCodeAt(end - 1)
    if (code === 41) {
      if (closeParen <= openParen) {
        break
      }
      closeParen--
    } else if (code === 93) {
      if (closeBracket <= openBracket) {
        break
      }
      closeBracket--
    } else if (
      code !== 33 &&
      code !== 34 &&
      code !== 39 &&
      code !== 42 &&
      code !== 44 &&
      code !== 46 &&
      code !== 58 &&
      code !== 59 &&
      code !== 63 &&
      code !== 95 &&
      code !== 126
    ) {
      break
    } else if (code === 59 && endsWithEntityReference(text, start, end)) {
      break
    } else if ((code === 42 || code === 95) && oddBackslashesBefore(text, end - 1, start)) {
      break
    }
    end--
  }
  return end
}

function lastContext(text: string): string {
  return text.slice(-2)
}

function firstContext(text: string): string {
  return text.slice(0, 2)
}

function sampleFlank(before: string, run: string, after: string, char: '*' | '_' | '~'): number {
  const sample = before + run + after
  return flanking(sample, before.length, before.length + run.length, char, false, false)
}

function runWouldCloseMark(
  parts: string[],
  openMarks: readonly InlineOpenMark[],
  url: string,
  value: string,
  runStart: number,
  runEnd: number
): boolean {
  const charCode = value.charCodeAt(runStart)
  const char = charCode === 42 ? '*' : charCode === 95 ? '_' : '~'
  const run = value.slice(runStart, runEnd)
  const before =
    runStart === 0 ? lastContext(url) : value.slice(Math.max(0, runStart - 2), runStart)
  const flank = sampleFlank(before, run, firstContext(value.slice(runEnd)), char)
  if ((flank & 2) === 0) {
    return false
  }
  const closerCanOpen = (flank & 1) !== 0
  for (const mark of openMarks) {
    if (mark.delim[0] !== char) {
      continue
    }
    if (char === '~') {
      return true
    }
    let beforeText = ''
    for (let i = mark.openIdx - 1; i >= 0; i--) {
      if (parts[i]) {
        beforeText = lastContext(parts[i]!)
        break
      }
    }
    let afterText = ''
    for (let i = mark.openIdx + 1; i < parts.length; i++) {
      if (parts[i]) {
        afterText = firstContext(parts[i]!)
        break
      }
    }
    const openSample = beforeText + mark.delim + afterText
    let openStart = beforeText.length
    let openEnd = openStart + mark.delim.length
    while (openStart > 0 && openSample.charCodeAt(openStart - 1) === char.charCodeAt(0)) {
      openStart--
    }
    while (openEnd < openSample.length && openSample.charCodeAt(openEnd) === char.charCodeAt(0)) {
      openEnd++
    }
    const openFlank = flanking(openSample, openStart, openEnd, char, false, false)
    if ((openFlank & 1) === 0) {
      continue
    }
    const openLen = openEnd - openStart
    if (
      ((openFlank & 2) !== 0 || closerCanOpen) &&
      (openLen + run.length) % 3 === 0 &&
      (openLen % 3 !== 0 || run.length % 3 !== 0)
    ) {
      continue
    }
    return true
  }
  return false
}

/** Length of a trailing punctuation run that can be written raw after a bare URL without changing marks. */
export function safeBareUrlTrailLength(
  parts: string[],
  openMarks: readonly InlineOpenMark[],
  value: string
): number {
  let urlPartIdx = -1
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i]) {
      urlPartIdx = i
      break
    }
  }
  if (urlPartIdx === -1) {
    return 0
  }
  const url = parts[urlPartIdx]!
  if (!/^https?:\/\//i.test(url)) {
    return 0
  }
  let end = 0
  while (end < value.length) {
    const code = value.charCodeAt(end)
    if (code === 60 || code === 62 || isSpaceCode(code)) {
      break
    }
    end++
  }
  if (end === 0) {
    return 0
  }
  const schemeEnd = url.indexOf('://') + 3
  const candidate = url + value.slice(0, end)
  if (trimBareUrlEnd(candidate, schemeEnd, candidate.length) !== url.length) {
    return 0
  }
  for (let i = 0; i < end;) {
    const code = value.charCodeAt(i)
    if (code === 42 || code === 95 || code === 126) {
      let runEnd = i + 1
      while (runEnd < end && value.charCodeAt(runEnd) === code) {
        runEnd++
      }
      if (runWouldCloseMark(parts, openMarks, url, value, i, runEnd)) {
        return 0
      }
      i = runEnd
    } else {
      i++
    }
  }
  return end
}
