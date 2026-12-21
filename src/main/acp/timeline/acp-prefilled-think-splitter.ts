// Defensive split for DeepSeek replies whose opening <think> was prefilled away: the leading
// reasoning through the first closing tag belongs in the reasoning row, not the answer body.
// Literal tags inside Markdown code fences and inline code spans are ignored.

export type AcpThinkFallbackSegment = {
  channel: 'assistant' | 'reasoning'
  text: string
}

type ThinkBoundary = { kind: 'open' | 'close'; end: number }

type ThinkMode = 'undetermined' | 'passthrough' | 'after-reasoning'

const OPEN_TAG = '<think>'
const CLOSE_TAG = '</think>'

type CodeFence = { char: '`' | '~'; length: number }
type TextRange = { start: number; end: number }

function fenceOpener(line: string): CodeFence | null {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
  if (!match) {
    return null
  }
  const marker = match[1]!
  const info = match[2] ?? ''
  if (marker[0] === '`' && info.includes('`')) {
    return null
  }
  return { char: marker[0] as CodeFence['char'], length: marker.length }
}

function fenceCloses(line: string, fence: CodeFence): boolean {
  const marker = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1]
  return marker !== undefined && marker[0] === fence.char && marker.length >= fence.length
}

/** Closed fence ranges plus the start of an unclosed fence whose remaining lines stay hidden. */
function fencedCode(text: string): { ranges: TextRange[]; unclosedFrom: number | null } {
  const ranges: TextRange[] = []
  let fence: CodeFence | null = null
  let fenceStart = 0
  let lineStart = 0
  for (;;) {
    const newline = text.indexOf('\n', lineStart)
    const lineEnd = newline === -1 ? text.length : newline
    const line = text.slice(lineStart, lineEnd).replace(/\r$/, '')
    if (fence) {
      if (fenceCloses(line, fence)) {
        ranges.push({ start: fenceStart, end: lineEnd })
        fence = null
      }
    } else {
      const opened = fenceOpener(line)
      if (opened) {
        fence = opened
        fenceStart = lineStart
      }
    }
    if (newline === -1) {
      break
    }
    lineStart = newline + 1
  }
  return { ranges, unclosedFrom: fence ? fenceStart : null }
}

function visibleRanges(text: string, hidden: readonly TextRange[], limit: number): TextRange[] {
  const visible: TextRange[] = []
  let cursor = 0
  for (const range of hidden) {
    if (range.start >= limit) {
      break
    }
    if (range.start > cursor) {
      visible.push({ start: cursor, end: Math.min(range.start, limit) })
    }
    cursor = Math.max(cursor, range.end)
  }
  if (cursor < limit) {
    visible.push({ start: cursor, end: limit })
  }
  return visible
}

/** First think tag outside Markdown code. An unmatched backtick hides a streaming inline-code tail. */
function findThinkBoundary(text: string): ThinkBoundary | null {
  const { ranges, unclosedFrom } = fencedCode(text)
  const limit = unclosedFrom ?? text.length
  for (const { start, end } of visibleRanges(text, ranges, limit)) {
    let index = start
    while (index < end) {
      if (text[index] === '`') {
        let ticks = 1
        while (index + ticks < end && text[index + ticks] === '`') {
          ticks += 1
        }
        let closing = index + ticks
        let closedEnd = -1
        while (closing < end) {
          if (text[closing] !== '`') {
            closing += 1
            continue
          }
          let run = 1
          while (closing + run < end && text[closing + run] === '`') {
            run += 1
          }
          if (run === ticks) {
            closedEnd = closing + run
            break
          }
          closing += run
        }
        // The closing run may arrive in a later chunk: hold tokens after an open span.
        if (closedEnd === -1) {
          return null
        }
        index = closedEnd
        continue
      }
      if (text[index] === '<') {
        if (index + CLOSE_TAG.length <= end && text.startsWith(CLOSE_TAG, index)) {
          return { kind: 'close', end: index + CLOSE_TAG.length }
        }
        if (index + OPEN_TAG.length <= end && text.startsWith(OPEN_TAG, index)) {
          return { kind: 'open', end: index + OPEN_TAG.length }
        }
      }
      index += 1
    }
  }
  return null
}

/** One assistant text stream: buffers until the leading tag is decided, then stays in that mode. */
export class AcpPrefilledThinkStream {
  private mode: ThinkMode = 'undetermined'
  private buffer = ''
  private trimLeading = false

  push(text: string): AcpThinkFallbackSegment[] {
    if (!text) {
      return []
    }
    if (this.mode === 'passthrough') {
      return [{ channel: 'assistant', text }]
    }
    if (this.mode === 'after-reasoning') {
      return this.afterReasoning(text)
    }
    this.buffer += text
    const boundary = findThinkBoundary(this.buffer)
    if (!boundary) {
      return []
    }
    if (boundary.kind === 'open') {
      this.mode = 'passthrough'
      const whole = this.buffer
      this.buffer = ''
      return [{ channel: 'assistant', text: whole }]
    }
    // A missing opening tag with one or more closing tags: first closing tag wins. Later tags stay in the body.
    const reasoning = this.buffer.slice(0, boundary.end)
    const remainder = this.buffer.slice(boundary.end)
    this.buffer = ''
    this.mode = 'after-reasoning'
    const segments: AcpThinkFallbackSegment[] = []
    if (reasoning) {
      segments.push({ channel: 'reasoning', text: reasoning })
    }
    const body = remainder.trimStart()
    if (body) {
      this.trimLeading = false
      segments.push({ channel: 'assistant', text: body })
    } else {
      this.trimLeading = true
    }
    return segments
  }

  /** Turn ended before a tag was found: release all buffered text unchanged as the assistant body. */
  flush(): AcpThinkFallbackSegment[] {
    const buffered = this.mode === 'undetermined' ? this.buffer : ''
    this.buffer = ''
    if (this.mode === 'undetermined') {
      this.mode = 'passthrough'
    }
    return buffered ? [{ channel: 'assistant', text: buffered }] : []
  }

  private afterReasoning(text: string): AcpThinkFallbackSegment[] {
    if (!this.trimLeading) {
      return [{ channel: 'assistant', text }]
    }
    const body = text.trimStart()
    if (!body) {
      return []
    }
    this.trimLeading = false
    return [{ channel: 'assistant', text: body }]
  }
}
