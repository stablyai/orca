// Keep pure and Electron-free: imported by both the orca-port-scan worker and main-process metadata readers.

// The length limit keeps a long dotted Java command line from freezing the main thread (#104223).
export const CONTAINER_PROCESS_RE =
  /\b(com\.[\w.-]{1,64}\.backend|com\.container\w*|container\w*)\b/i

const COMPACT_THRESHOLD_CHARS = 8_192
// Matches a path start boundary (whitespace, quote, or `=`) immediately before `/` —
// the only positions where WorkspacePortPathIndex.findCommand can begin a POSIX workspace match.
const POSIX_PATH_START_RE = /[\s"'=]\//
const MAX_RETAINED_PS_CHARS = 2 * 1024 * 1024

function isClasspathEntryCandidate(entry: string): boolean {
  return (
    entry.length >= 2 &&
    entry.charCodeAt(0) === 58 &&
    entry.charCodeAt(1) === 47 &&
    entry.charCodeAt(2) !== 47 &&
    !entry.includes('\0') &&
    !POSIX_PATH_START_RE.test(entry)
  )
}

/** Drop provably unmatchable POSIX `:/...` classpath entries while preserving all workspace and container matches. */
export function compactPosixClasspathCommandLine(commandLine: string): string {
  if (commandLine.length <= COMPACT_THRESHOLD_CHARS) {
    return commandLine
  }
  const firstColon = commandLine.indexOf(':')
  if (firstColon === -1) {
    return commandLine
  }
  const prefix = commandLine.slice(0, firstColon)
  let hasContainerMatch = CONTAINER_PROCESS_RE.test(prefix)
  const kept: string[] = [prefix]
  let start = firstColon
  for (
    let nextColon = commandLine.indexOf(':', start + 1);
    nextColon !== -1;
    nextColon = commandLine.indexOf(':', start + 1)
  ) {
    const entry = commandLine.slice(start, nextColon)
    const entryHasContainer = !hasContainerMatch && CONTAINER_PROCESS_RE.test(entry)
    if (entryHasContainer) {
      hasContainerMatch = true
    }
    if (entryHasContainer || !isClasspathEntryCandidate(entry)) {
      kept.push(entry)
    }
    start = nextColon
  }
  kept.push(commandLine.slice(start))
  return kept.join('')
}

/** Stream `/bin/ps` stdout line-by-line, dropping unmatchable `:/...` classpath entries before worker IPC. */
export class DarwinPsOutput {
  private retained = ''
  private line = ''
  private kept = ''
  private pendingSegment = ''
  private compacting = false
  private seenColon = false
  private lineHasContainerMatch = false
  private lineHasData = false

  write(chunk: string): void {
    let start = 0
    for (let newline = chunk.indexOf('\n'); newline !== -1; newline = chunk.indexOf('\n', start)) {
      this.appendSegment(chunk.slice(start, newline))
      this.flushLine()
      start = newline + 1
    }
    if (start < chunk.length) {
      this.appendSegment(chunk.slice(start))
    }
  }

  finish(): string {
    if (this.lineHasData) {
      throw new Error('Incomplete port scan observation.')
    }
    return this.retained
  }

  private appendSegment(segment: string): void {
    if (segment.length === 0) {
      return
    }
    this.lineHasData = true
    if (!this.compacting) {
      if (this.line.length + segment.length <= COMPACT_THRESHOLD_CHARS) {
        this.line += segment
        return
      }
      this.compacting = true
      const buffered = this.line
      this.line = ''
      if (buffered.length > 0) {
        this.appendCompacted(buffered)
      }
    }
    this.appendCompacted(segment)
  }

  private appendCompacted(text: string): void {
    let start = 0
    for (let colon = text.indexOf(':'); colon !== -1; colon = text.indexOf(':', start)) {
      this.appendPending(text.slice(start, colon))
      this.flushColonSegment()
      this.pendingSegment = ':'
      start = colon + 1
    }
    if (start < text.length) {
      this.appendPending(text.slice(start))
    }
  }

  private appendPending(part: string): void {
    if (part.length === 0) {
      return
    }
    if (
      this.retained.length + this.kept.length + this.pendingSegment.length + part.length + 1 >
      MAX_RETAINED_PS_CHARS
    ) {
      throw new Error('Port scan output is too large.')
    }
    this.pendingSegment += part
  }

  private flushColonSegment(): void {
    const segment = this.pendingSegment
    this.pendingSegment = ''
    if (!this.seenColon) {
      this.seenColon = true
      this.lineHasContainerMatch = CONTAINER_PROCESS_RE.test(segment)
      this.kept += segment
      return
    }
    const segmentHasContainer = !this.lineHasContainerMatch && CONTAINER_PROCESS_RE.test(segment)
    if (segmentHasContainer) {
      this.lineHasContainerMatch = true
    }
    if (segmentHasContainer || !isClasspathEntryCandidate(segment)) {
      this.kept += segment
    }
  }

  private flushLine(): void {
    const line = this.compacting ? `${this.kept}${this.pendingSegment}` : this.line
    this.line = ''
    this.kept = ''
    this.pendingSegment = ''
    this.compacting = false
    this.seenColon = false
    this.lineHasContainerMatch = false
    this.lineHasData = false
    if (this.retained.length + line.length + 1 > MAX_RETAINED_PS_CHARS) {
      throw new Error('Port scan output is too large.')
    }
    this.retained += `${line}\n`
  }
}
