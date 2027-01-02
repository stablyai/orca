// Keep worker/client protocol free of Electron, worker_threads and child_process imports.

export const DIRECT_LINUX_PORTS =
  process.platform === 'linux' && (process.env.ORCA_LINUX_DIRECT_PORTS ?? '1') === '1'

export const PORT_SCAN_COMMAND_TIMEOUT_MS = 4_000
// The fallback watchdog must follow Node's primary execFile timeout.
export const WATCHDOG_GRACE_MS = 1_000
export const MAX_PORT_SCAN_COMMAND_LINE_CHARS = 8_192

const MAX_CLASSPATH_VALUE_CHARS = 1_024
const CLASSPATH_EDGE_CHARS = 512
const COMMAND_LINE_HEAD_CHARS = 4_096
const COMMAND_LINE_TAIL_CHARS = 4_090
const BOUNDARY_SEARCH_WINDOW = 512
const DARWIN_PS_PREFIX_RE = /^\s*\d+\s+.{24}\s+/

function isWhitespaceOrNul(code: number): boolean {
  return code === 32 || code === 0 || (code >= 9 && code <= 13)
}

function truncateClasspathValue(value: string): string {
  const sep = value.includes(':') ? ':' : value.includes(';') ? ';' : undefined
  let head = value.slice(0, CLASSPATH_EDGE_CHARS)
  let tail = value.slice(value.length - CLASSPATH_EDGE_CHARS)
  if (sep) {
    const headSep = head.lastIndexOf(sep)
    if (headSep > 0) {
      head = head.slice(0, headSep)
    }
    const tailSep = tail.indexOf(sep)
    if (tailSep !== -1 && tailSep + 1 < tail.length) {
      tail = tail.slice(tailSep + 1)
    }
    return `${head}${sep}...${sep}${tail}`
  }
  return `${head}...${tail}`
}

function collapseOversizedClasspaths(command: string): string {
  let parts: string[] | undefined
  let cursor = 0
  let i = 0
  while (i < command.length) {
    while (i < command.length && isWhitespaceOrNul(command.charCodeAt(i))) {
      i++
    }
    const tokenStart = i
    while (i < command.length && !isWhitespaceOrNul(command.charCodeAt(i))) {
      i++
    }
    const tokenEnd = i
    if (tokenStart === tokenEnd) {
      break
    }
    const token = command.slice(tokenStart, tokenEnd)
    let valueStart = -1
    let valueEnd = -1
    if (token.startsWith('-Djava.class.path=')) {
      valueStart = tokenStart + '-Djava.class.path='.length
      valueEnd = tokenEnd
    } else if (token.startsWith('--class-path=')) {
      valueStart = tokenStart + '--class-path='.length
      valueEnd = tokenEnd
    } else if (token === '-classpath' || token === '-cp' || token === '--class-path') {
      while (i < command.length && isWhitespaceOrNul(command.charCodeAt(i))) {
        i++
      }
      valueStart = i
      while (i < command.length && !isWhitespaceOrNul(command.charCodeAt(i))) {
        i++
      }
      valueEnd = i
    }
    if (valueStart !== -1 && valueEnd - valueStart > MAX_CLASSPATH_VALUE_CHARS) {
      parts ??= []
      parts.push(
        command.slice(cursor, valueStart),
        truncateClasspathValue(command.slice(valueStart, valueEnd))
      )
      cursor = valueEnd
    }
  }
  if (!parts) {
    return command
  }
  parts.push(command.slice(cursor))
  return parts.join('')
}

/** Bound oversized command lines (e.g. Java -classpath) while keeping head, tail, and flags intact. */
export function boundPortScanCommandLine(commandLine: string): string {
  if (commandLine.length <= MAX_PORT_SCAN_COMMAND_LINE_CHARS) {
    return commandLine
  }
  const collapsed = collapseOversizedClasspaths(commandLine)
  if (collapsed.length <= MAX_PORT_SCAN_COMMAND_LINE_CHARS) {
    return collapsed
  }
  let headEnd = COMMAND_LINE_HEAD_CHARS
  for (let i = headEnd; i > headEnd - BOUNDARY_SEARCH_WINDOW && i > 0; i--) {
    if (isWhitespaceOrNul(collapsed.charCodeAt(i - 1))) {
      headEnd = i - 1
      break
    }
  }
  let tailStart = collapsed.length - COMMAND_LINE_TAIL_CHARS
  const tailLimit = Math.min(collapsed.length, tailStart + BOUNDARY_SEARCH_WINDOW)
  for (let i = tailStart; i < tailLimit; i++) {
    if (isWhitespaceOrNul(collapsed.charCodeAt(i))) {
      tailStart = i + 1
      break
    }
  }
  while (tailStart < collapsed.length && isWhitespaceOrNul(collapsed.charCodeAt(tailStart))) {
    tailStart++
  }
  if (tailStart >= collapsed.length) {
    return collapsed.slice(0, headEnd)
  }
  return `${collapsed.slice(0, headEnd)} ... ${collapsed.slice(tailStart)}`
}

/** Bound only the command= column of a BSD ps row so pid and fixed-width lstart stay intact. */
export function boundDarwinPsLine(line: string): string {
  if (line.length <= MAX_PORT_SCAN_COMMAND_LINE_CHARS) {
    return line
  }
  const prefix = DARWIN_PS_PREFIX_RE.exec(line)
  if (!prefix) {
    return line
  }
  const command = line.slice(prefix[0].length)
  if (command.length <= MAX_PORT_SCAN_COMMAND_LINE_CHARS) {
    return line
  }
  return `${prefix[0]}${boundPortScanCommandLine(command)}`
}

export type DarwinPortScanOperation = 'listeners' | 'attribution'

export type PortScanCommandRequest = {
  id: number
  command: string
  args: string[]
  darwinOperation?: DarwinPortScanOperation
  /** Monotonic deadline shared by both Stop ownership checks. */
  deadline?: number
  /** Linux only: list holders of these socket inodes from /proc instead of running command/args. */
  linuxSocketInodes?: number[]
}

export type PortScanCommandResponse =
  | { id: number; ok: true; stdout: string; spawnMs: number }
  | { id: number; ok: false; timedOut: boolean; retryListing?: boolean; error: string }

/** Error subclasses do not survive structured clone; reconstruct this from the worker's timedOut flag. */
export class PortScanCommandTimeoutError extends Error {
  constructor(
    message: string,
    readonly retryListing = false
  ) {
    super(message)
    this.name = 'PortScanCommandTimeoutError'
  }
}

export function portScanCommandTimeoutMessage(command: string, timeoutMs: number): string {
  return `${command} timed out after ${timeoutMs}ms`
}
