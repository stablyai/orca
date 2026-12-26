export type MarkerLine = { line: string; text: string }
type LegacyEncodingLabel = 'utf-16le' | 'utf-16be' | 'utf-32le' | 'utf-32be'

const BOMLESS_ENCODINGS: Record<string, LegacyEncodingLabel> = {
  utf16le: 'utf-16le',
  utf16lebom: 'utf-16le',
  utf16be: 'utf-16be',
  utf16bebom: 'utf-16be',
  utf32le: 'utf-32le',
  utf32lebom: 'utf-32le',
  utf32be: 'utf-32be',
  utf32bebom: 'utf-32be'
}

// Incremental O(1)-per-character state machine for `^(<{7,}|>{7,}) `.
// Avoids quadratic regex rescanning on long lines of repeated `<` or `>` characters.
function createLineMarkerMatcher() {
  let state: 'prefix' | 'match' | 'skip' = 'prefix'
  let markerChar: '<' | '>' | '' = ''
  let markerCount = 0
  let matchedParts: string[] = []
  const reset = (): void => {
    state = 'prefix'
    markerChar = ''
    markerCount = 0
    matchedParts = []
  }
  return {
    feed(text: string): void {
      if (state === 'skip' || text.length === 0) {
        return
      }
      if (state === 'match') {
        matchedParts.push(text)
        return
      }
      for (let i = 0; i < text.length; i += 1) {
        const ch = text[i]
        if (markerCount === 0 && (ch === '<' || ch === '>')) {
          markerChar = ch
          markerCount = 1
        } else if (markerCount > 0 && ch === markerChar) {
          markerCount += 1
        } else if (ch === ' ' && markerCount >= 7) {
          state = 'match'
          matchedParts.push(markerChar.repeat(markerCount), text.slice(i))
          return
        } else {
          state = 'skip'
          return
        }
      }
    },
    endLine(): string | null {
      const matched = state === 'match' ? matchedParts.join('').trimEnd() : null
      reset()
      return matched
    }
  }
}

export function createAddedMarkerScanner() {
  const markers: MarkerLine[] = []
  const matcher = createLineMarkerMatcher()
  let inHunk = false
  let lineNumber = 0
  let headerRemainder = ''
  let lineState: 'start' | 'header' | 'added' | 'other' = 'start'
  const finishCurrentLine = (): void => {
    if (lineState === 'header') {
      if (headerRemainder.startsWith('@@ ')) {
        inHunk = true
      }
      headerRemainder = ''
    } else if (lineState === 'added') {
      lineNumber += 1
      const matched = matcher.endLine()
      if (matched !== null) {
        markers.push({ line: String(lineNumber), text: matched })
      }
    }
    lineState = 'start'
  }
  const processSegment = (segment: string, endsWithNewline: boolean): void => {
    let idx = 0
    if (lineState === 'start') {
      if (segment.length === 0) {
        if (endsWithNewline) {
          finishCurrentLine()
        }
        return
      }
      if (!inHunk) {
        lineState = segment[0] === '@' ? 'header' : 'other'
      } else if (segment[0] === '+') {
        lineState = 'added'
        idx = 1
      } else {
        lineState = 'other'
      }
    }
    if (lineState === 'header' && headerRemainder.length < 3) {
      headerRemainder += segment.slice(idx, idx + (3 - headerRemainder.length))
      if (headerRemainder.length >= 3 && !headerRemainder.startsWith('@@ ')) {
        lineState = 'other'
        headerRemainder = ''
      }
    } else if (lineState === 'added') {
      matcher.feed(segment.slice(idx))
    }
    if (endsWithNewline) {
      finishCurrentLine()
    }
  }
  return {
    feed(chunk: string): void {
      let start = 0
      while (start < chunk.length) {
        const newline = chunk.indexOf('\n', start)
        if (newline === -1) {
          processSegment(chunk.slice(start), false)
          return
        }
        processSegment(chunk.slice(start, newline), true)
        start = newline + 1
      }
    },
    finish(): MarkerLine[] {
      if (lineState !== 'start') {
        finishCurrentLine()
      }
      return markers
    }
  }
}

function detectLegacyStageEncoding(
  header: Buffer,
  workingTreeEncoding: string
): { label: LegacyEncodingLabel; bomBytes: number } | null {
  if (
    header.length >= 4 &&
    header[0] === 0xff &&
    header[1] === 0xfe &&
    header[2] === 0 &&
    header[3] === 0
  ) {
    return { label: 'utf-32le', bomBytes: 4 }
  }
  if (
    header.length >= 4 &&
    header[0] === 0 &&
    header[1] === 0 &&
    header[2] === 0xfe &&
    header[3] === 0xff
  ) {
    return { label: 'utf-32be', bomBytes: 4 }
  }
  if (header.length >= 2 && header[0] === 0xff && header[1] === 0xfe) {
    return { label: 'utf-16le', bomBytes: 2 }
  }
  if (header.length >= 2 && header[0] === 0xfe && header[1] === 0xff) {
    return { label: 'utf-16be', bomBytes: 2 }
  }
  // Only decode BOM-less legacy blobs when raw header bytes contain NULs (UTF-8 stages do not).
  if (!header.includes(0)) {
    return null
  }
  const label = BOMLESS_ENCODINGS[workingTreeEncoding.toLowerCase().replace(/[^a-z0-9]/g, '')]
  return label ? { label, bomBytes: 0 } : null
}

function decodeUtf32Chunk(bytes: Buffer, littleEndian: boolean): string | null {
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += 4) {
    const cp = littleEndian ? bytes.readUInt32LE(i) : bytes.readUInt32BE(i)
    if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
      return null
    }
    parts.push(String.fromCodePoint(cp))
  }
  return parts.join('')
}

export function createStageBlobMarkerDecoder(workingTreeEncoding: string) {
  const texts: string[] = []
  const matcher = createLineMarkerMatcher()
  let headerChunks: Buffer[] = []
  let headerLength = 0
  let label: LegacyEncodingLabel | null = null
  let unitBytes = 2
  let utf16Decoder: TextDecoder | null = null
  let pending: Buffer = Buffer.alloc(0)
  let sawLineContent = false
  let aborted = false
  const feedText = (decoded: string): boolean => {
    if (decoded.includes('\0')) {
      aborted = true
      return true
    }
    let start = 0
    while (start < decoded.length) {
      const newline = decoded.indexOf('\n', start)
      if (newline === -1) {
        matcher.feed(decoded.slice(start))
        sawLineContent = true
        return false
      }
      matcher.feed(decoded.slice(start, newline))
      const matched = matcher.endLine()
      if (matched !== null) {
        texts.push(matched)
      }
      sawLineContent = false
      start = newline + 1
    }
    return false
  }
  const processBodyBytes = (chunk: Buffer): boolean => {
    if (chunk.length === 0) {
      return false
    }
    const combined = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk
    const alignedLength = combined.length - (combined.length % unitBytes)
    pending =
      alignedLength < combined.length
        ? Buffer.from(combined.subarray(alignedLength))
        : Buffer.alloc(0)
    if (alignedLength === 0) {
      return false
    }
    const aligned = combined.subarray(0, alignedLength)
    let decoded: string | null = null
    if (utf16Decoder) {
      try {
        decoded = utf16Decoder.decode(aligned, { stream: true })
      } catch {
        aborted = true
        return true
      }
    } else {
      decoded = decodeUtf32Chunk(aligned, label === 'utf-32le')
      if (decoded === null) {
        aborted = true
        return true
      }
    }
    return feedText(decoded)
  }
  const initFromHeader = (header: Buffer): boolean => {
    const detected = detectLegacyStageEncoding(header, workingTreeEncoding)
    if (!detected) {
      aborted = true
      return true
    }
    label = detected.label
    unitBytes = label.startsWith('utf-32') ? 4 : 2
    if (label === 'utf-16le' || label === 'utf-16be') {
      utf16Decoder = new TextDecoder(label, { fatal: true })
    }
    return processBodyBytes(header.subarray(detected.bomBytes))
  }
  return {
    feed(chunk: Buffer): boolean {
      if (aborted) {
        return true
      }
      if (!label) {
        headerChunks.push(chunk)
        headerLength += chunk.length
        if (headerLength < 4) {
          return false
        }
        const header = headerChunks.length === 1 ? headerChunks[0] : Buffer.concat(headerChunks)
        headerChunks = []
        return initFromHeader(header)
      }
      return processBodyBytes(chunk)
    },
    finish(): string[] {
      if (!label && !aborted && headerLength > 0) {
        const header = headerChunks.length === 1 ? headerChunks[0] : Buffer.concat(headerChunks)
        headerChunks = []
        initFromHeader(header)
      }
      if (aborted || !label || pending.length !== 0) {
        return []
      }
      if (utf16Decoder) {
        try {
          const tail = utf16Decoder.decode()
          if (tail.length > 0 && feedText(tail)) {
            return []
          }
        } catch {
          return []
        }
      }
      if (sawLineContent) {
        const matched = matcher.endLine()
        if (matched !== null) {
          texts.push(matched)
        }
      }
      return texts
    }
  }
}
