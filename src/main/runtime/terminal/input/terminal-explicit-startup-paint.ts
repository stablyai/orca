import { stripAnsiEscapeSequences } from '../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { normalizeTerminalChunk } from '../output/terminal-ansi-normalization'

// eslint-disable-next-line no-control-regex -- control bytes are exactly what is not visible.
const VISIBLE_CHARACTER_RE = /[^\s\u0000-\u001f\u007f-\u009f]/

export function hasVisibleTerminalText(text: string): boolean {
  return VISIBLE_CHARACTER_RE.test(stripAnsiEscapeSequences(text))
}

type StartupPaint = 'unseen' | 'provisional' | 'inside-command' | 'between-commands' | 'seen'
type Boundary = { kind: 'start' | 'finish'; start: number; end: number }

/** Startup-only evidence. Provisional text from shells without markers cannot survive a real C. */
export class ExplicitTerminalStartupPaint {
  private state: StartupPaint = 'unseen'
  private armed = false
  private boundaries: Boundary[] | null = null

  arm(): void {
    this.armed = true
  }

  get awaiting(): boolean {
    return this.armed && this.state !== 'provisional' && this.state !== 'seen'
  }

  noteGap(): void {
    // A missing command start can reopen the span; the gap itself is not paint.
    if (this.state === 'between-commands') {
      this.state = 'unseen'
    }
  }

  noteBoundary(kind: Boundary['kind'], start: number, end: number): void {
    if (this.state !== 'seen') {
      const boundaries = (this.boundaries ??= [])
      boundaries.push({ kind, start: Math.max(0, start), end })
    }
  }

  observe(data: string, normalizedText: string, pendingAnsi: string): void {
    const boundaries = this.boundaries
    this.boundaries = null
    if (this.state === 'seen') {
      return
    }
    if (!boundaries) {
      if (
        this.state !== 'provisional' &&
        this.state !== 'between-commands' &&
        hasVisibleTerminalText(normalizedText)
      ) {
        this.state = this.state === 'inside-command' ? 'seen' : 'provisional'
      }
      return
    }
    // Use the stream carry only for the initial span; a complete OSC is a fresh boundary.
    let start = 0
    for (const boundary of boundaries) {
      if (
        (this.state === 'inside-command' || this.state === 'unseen') &&
        start < boundary.start &&
        hasVisibleTerminalText(
          normalizeTerminalChunk(data.slice(start, boundary.start), start === 0 ? pendingAnsi : '')
            .text
        )
      ) {
        if (this.state === 'inside-command') {
          this.state = 'seen'
          return
        }
        this.state = 'provisional'
      }
      if (boundary.kind === 'start') {
        this.state = 'inside-command'
      } else if (this.state === 'inside-command') {
        this.state = 'between-commands'
      }
      start = boundary.end
    }
    if (
      this.state === 'inside-command' &&
      hasVisibleTerminalText(normalizeTerminalChunk(data.slice(start)).text)
    ) {
      this.state = 'seen'
    }
  }
}
