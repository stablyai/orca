/* eslint-disable no-control-regex -- control bytes are what this module removes from replies. */
import { stripAnsiEscapeSequences } from '../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { stripFeishuBidiControls } from './feishu-text'

// Feishu renders control bytes as garbage; keep the line and tab breaks that structure replies.
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g

/** Removes ANSI escape sequences and control characters, keeping newlines and tabs. */
export function stripAnsi(text: string): string {
  return stripFeishuBidiControls(stripAnsiEscapeSequences(text).replace(CONTROL_CHARACTERS, ''))
}

type Fence = {
  marker: '`' | '~'
  info: string
}

function fenceAt(line: string): Fence | null {
  const match = /^(`{3,}|~{3,})\s*([^\s`]*)/.exec(line.trimStart())
  if (!match) {
    return null
  }
  const marker = match[1][0]
  if (marker !== '`' && marker !== '~') {
    return null
  }
  return { marker, info: (match[2] ?? '').slice(0, 64) }
}

function openFence(fence: Fence): string {
  return `${fence.marker.repeat(3)}${fence.info}\n`
}

function closeFence(fence: Fence): string {
  return `${fence.marker.repeat(3)}\n`
}

/** Cuts before `room`, preferring a late space and never splitting a surrogate pair. */
function safeCut(text: string, room: number): number {
  let cut = Math.min(Math.max(room, 1), text.length)
  if (cut < text.length) {
    const code = text.charCodeAt(cut - 1)
    if (code >= 0xd800 && code <= 0xdbff) {
      cut = cut === 1 ? 2 : cut - 1
    }
  }
  const space = text.lastIndexOf(' ', cut - 1)
  return space > cut * 0.6 ? space + 1 : cut
}

/**
 * Splits a reply body into parts of at most `limit` UTF-16 units.
 * Line endings are normalised to `\n`; an open code fence is closed at one part's
 * end and reopened at the next part's start. A single part is returned unprefixed.
 */
function splitText(input: string, limit: number): string[] {
  const text = input.replace(/\r\n?/g, '\n')
  if (!text.trim()) {
    return []
  }
  if (text.length <= limit) {
    return [text]
  }

  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [text]
  const parts: string[] = []
  let current = ''
  let fence: Fence | null = null

  const flush = (withClose: boolean): void => {
    if (!current) {
      return
    }
    parts.push(withClose && fence ? current + closeFence(fence) : current)
    current = ''
  }
  const reopen = (): void => {
    if (!fence) {
      return
    }
    if (openFence(fence).length + closeFence(fence).length < limit) {
      current = openFence(fence)
    } else {
      fence = null
    }
  }

  for (const line of lines) {
    const start = fenceAt(line)
    const closing = fence !== null && start?.marker === fence.marker
    const reserve = fence && !closing ? closeFence(fence).length : 0

    // A reopened fence alone is not a part; split this line instead of emitting an empty code block.
    const fenceOnly = fence !== null && current === openFence(fence)
    if (current && current.length + line.length + reserve > limit && !fenceOnly) {
      flush(true)
      reopen()
    }

    if (current.length + line.length + reserve > limit) {
      let rest = line
      while (rest.length > 0) {
        const room = limit - current.length - (fence && !closing ? closeFence(fence).length : 0)
        if (room <= 0) {
          flush(true)
          reopen()
          continue
        }
        if (rest.length <= room) {
          current += rest
          break
        }
        const cut = safeCut(rest, room)
        current += rest.slice(0, cut)
        flush(true)
        rest = rest.slice(cut)
        reopen()
      }
    } else {
      current += line
    }

    if (start && !closing && fence === null) {
      fence = start
    } else if (closing) {
      fence = null
    }
  }

  flush(false)
  return parts
}

/** Splits a reply so each sent part, including its `(i/n)` prefix, fits `limit`. */
export function chunkText(input: string, limit = 4000): string[] {
  let bodyLimit = limit
  while (true) {
    const parts = splitText(input, bodyLimit)
    if (parts.length <= 1) {
      return parts
    }
    const nextLimit = Math.min(
      bodyLimit,
      Math.max(1, limit - `(${parts.length}/${parts.length}) `.length)
    )
    if (nextLimit === bodyLimit) {
      return parts.map((part, index) => `(${index + 1}/${parts.length}) ${part}`)
    }
    bodyLimit = nextLimit
  }
}
