import { terminalQueryReplyEnd } from '#shared/terminal/protocol/queries/terminal-query-reply'

// Ctrl-\ then q detaches; Ctrl-\ twice sends one Ctrl-\. Ctrl-\ is rarely bound and, unlike Ctrl-A/Ctrl-B, no shell or multiplexer leans on it.
const PREFIX = '\u001c'
// The attached program's keyboard modes reach this terminal too: kitty CSI-u and xterm modifyOtherKeys re-encode Ctrl-\.
const PREFIX_ENCODINGS = [PREFIX, '\u001b[27;5;92~'] as const
// Kitty's Ctrl-\ press, with or without an explicit press event type.
// oxlint-disable-next-line no-control-regex -- matches the ESC that starts the key
const KITTY_PREFIX_RE = /\u001b\[92(?::[0-9]*)*;5(?::1)?u/y
// One kitty CSI-u key event: its key code, then its event type when it has one.
// oxlint-disable-next-line no-control-regex -- matches the ESC that starts the key
const KITTY_KEY_RE = /\u001b\[([0-9]+)(?::[0-9]*)*(?:;[0-9]*(?::([0-9]))?)?(?:;[0-9:]*)?u/y
const KITTY_MODIFIER_KEYS = { first: 57441, last: 57452 }
const ESC = '\u001b'
// q or Q (Shift) as kitty's report-all-keys mode encodes it, press events only.
// oxlint-disable-next-line no-control-regex -- matches the ESC that starts the key
const KITTY_Q_RE = /\u001b\[113(?::[0-9]*)*(?:;[12](?::1)?)?u/y
const PASTE_START = '\u001b[200~'
const PASTE_END = '\u001b[201~'
// A read can stop inside a CSI, OSC, DCS or APC sequence; the rest may arrive with the next read.
/* oxlint-disable no-control-regex -- the grammar matches ESC/BEL by definition */
const UNFINISHED_SEQUENCE_RE = new RegExp(
  '^\\u001b(?:\\[[?>=]?[0-9;:]*\\$?|\\][0-9]*(?:;[^\\u0007\\u001b]*)?\\u001b?|[P_][^\\u001b]*\\u001b?)?$'
)
/* oxlint-enable no-control-regex */
const MAX_HELD = 512
// A lone Escape or Alt with one key; anything longer held came from the terminal in one read.
const LONGEST_TYPED_ESCAPE = 2
// A reply split right after its CSI looks like Alt-[, which therefore waits for the next read too.
const CSI = '\u001b['
// Replies carry parameters, so a held CSI completed without one was typed: Alt-[ then a key.
const CSI_PARAMETER_RE = /[0-?]/
// A cursor position query (DSR 6 or DECXCPR) in the attached program's output; one split across frames keeps up to 4 chars in the earlier one.
// oxlint-disable-next-line no-control-regex -- matches the ESC that starts the query
const CURSOR_REPORT_QUERY_RE = /\u001b\[\??6n/g
const CURSOR_REPORT_QUERY_TAIL = 4
/** How long a lone Escape or Alt key waits for the next read before it goes out, as with tmux's escape-time. */
export const HELD_INPUT_FLUSH_MS = 10
/** How long a longer fragment, such as a reply split across reads (over SSH too), waits before it goes out as keys. */
export const HELD_SEQUENCE_FLUSH_MS = 200

export type AttachInputPart = { kind: 'keys' | 'reply'; text: string }
export type AttachInputScan = { parts: AttachInputPart[]; detach: boolean }
type Token = { kind: 'prefix' | 'reply' | 'paste' | 'key' | 'passive'; text: string }

/** Splits local input into keys and the terminal's query replies across reads, and spots the detach keys. Pastes pass through untouched. */
export class AttachInputScanner {
  private armed = false
  private pasting = false
  private held = ''
  private cursorReportsAwaited = 0
  private outputTail = ''

  /** Counts the cursor position queries in output written to this terminal: only those make its CPR-shaped input a reply. */
  observeOutput(output: string): void {
    const text = this.outputTail + output
    let counted = 0
    for (const query of text.matchAll(CURSOR_REPORT_QUERY_RE)) {
      this.cursorReportsAwaited += 1
      counted = query.index + query[0].length
    }
    this.outputTail = text.slice(Math.max(counted, text.length - CURSOR_REPORT_QUERY_TAIL))
  }

  /** How long held input waits for its rest before a `final` scan sends it as keys; null when nothing waits. */
  get flushAfterMs(): number | null {
    if (this.pasting || this.held === '') {
      return null
    }
    return mayBeTypedEscape(this.held) ? HELD_INPUT_FLUSH_MS : HELD_SEQUENCE_FLUSH_MS
  }

  /** `final` sends whatever is held as typed keys: its wait for the rest of a sequence ran out. */
  scan(input: string, final = false): AttachInputScan {
    const text = this.held + input
    const typedCsi = this.held === CSI && input !== '' && !CSI_PARAMETER_RE.test(input[0])
    this.held = ''
    const parts: AttachInputPart[] = []
    const emit = (kind: AttachInputPart['kind'], chunk: string): void => {
      const last = parts.at(-1)
      if (kind === 'keys' && last?.kind === 'keys') {
        last.text += chunk
      } else if (chunk) {
        parts.push({ kind, text: chunk })
      }
    }
    let index = 0
    while (index < text.length) {
      if (this.pasting) {
        const end = text.indexOf(PASTE_END, index)
        if (end !== -1) {
          emit('keys', text.slice(index, end + PASTE_END.length))
          index = end + PASTE_END.length
          this.pasting = false
          continue
        }
        // Paste goes out as it arrives; only a possible start of its end marker waits.
        const keep = partialSuffix(text, index)
        emit('keys', text.slice(index, text.length - keep))
        this.held = text.slice(text.length - keep)
        break
      }
      KITTY_Q_RE.lastIndex = index
      if (this.armed && KITTY_Q_RE.test(text)) {
        return { parts, detach: true }
      }
      const token: Token | null =
        typedCsi && index === 0 ? { kind: 'key', text: ESC } : this.tokenAt(text, index, final)
      if (!token) {
        this.held = text.slice(index)
        break
      }
      index += token.text.length
      if (this.armed && token.kind !== 'reply' && token.kind !== 'passive') {
        this.armed = false
        if (token.text === 'q' || token.text === 'Q') {
          return { parts, detach: true }
        }
        emit('keys', PREFIX)
        if (token.kind === 'prefix') {
          continue
        }
      }
      if (token.kind === 'prefix') {
        this.armed = true
      } else {
        this.pasting = token.kind === 'paste'
        emit(token.kind === 'reply' ? 'reply' : 'keys', token.text)
      }
    }
    return { parts, detach: false }
  }

  /** The token at `index`, or null when an unfinished sequence there should wait for more input. */
  private tokenAt(text: string, index: number, final: boolean): Token | null {
    const prefix = PREFIX_ENCODINGS.find((encoding) => text.startsWith(encoding, index))
    if (prefix) {
      return { kind: 'prefix', text: prefix }
    }
    KITTY_PREFIX_RE.lastIndex = index
    if (KITTY_PREFIX_RE.test(text)) {
      return { kind: 'prefix', text: text.slice(index, KITTY_PREFIX_RE.lastIndex) }
    }
    if (text[index] !== ESC) {
      return { kind: 'key', text: text[index] }
    }
    if (text.startsWith(PASTE_START, index)) {
      return { kind: 'paste', text: PASTE_START }
    }
    const replyEnd = terminalQueryReplyEnd(text, index)
    if (replyEnd !== -1) {
      const reply = text.slice(index, replyEnd)
      // Modified F3 (Shift-F3 is ESC[1;2R) is byte-identical to a cursor report, so only an awaited report is a reply.
      if (!reply.endsWith('R')) {
        return { kind: 'reply', text: reply }
      }
      if (this.cursorReportsAwaited === 0) {
        return { kind: 'key', text: reply }
      }
      this.cursorReportsAwaited -= 1
      return { kind: 'reply', text: reply }
    }
    const passive = kittyPassiveKeyAt(text, index)
    if (passive) {
      return { kind: 'passive', text: passive }
    }
    const rest = text.slice(index)
    return !final && rest.length <= MAX_HELD && UNFINISHED_SEQUENCE_RE.test(rest)
      ? null
      : { kind: 'key', text: ESC }
  }
}

/** A kitty repeat or release event, or a modifier key alone: none of them is the key after the prefix. */
function kittyPassiveKeyAt(text: string, index: number): string | null {
  KITTY_KEY_RE.lastIndex = index
  const match = KITTY_KEY_RE.exec(text)
  if (!match) {
    return null
  }
  const code = Number(match[1])
  const modifierKey = code >= KITTY_MODIFIER_KEYS.first && code <= KITTY_MODIFIER_KEYS.last
  return modifierKey || match[2] === '2' || match[2] === '3' ? match[0] : null
}

function mayBeTypedEscape(held: string): boolean {
  return held !== '' && held.length <= LONGEST_TYPED_ESCAPE && held !== CSI
}

/** Length of the longest tail of `text` (from `start`) that could begin the paste end marker. */
function partialSuffix(text: string, start: number): number {
  for (let length = Math.min(PASTE_END.length - 1, text.length - start); length > 0; length -= 1) {
    if (text.endsWith(PASTE_END.slice(0, length))) {
      return length
    }
  }
  return 0
}
