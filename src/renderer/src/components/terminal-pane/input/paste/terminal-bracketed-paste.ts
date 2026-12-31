import type { Terminal } from '@xterm/xterm'
import type { WindowsInputRecordNewline } from './terminal-paste-model'
import { flattenRetainedSlice } from '../../../../../../shared/text/flatten-retained-slice'
import {
  sanitizeBracketedPasteText,
  wrapTerminalBracketedPasteText
} from '../../../../../../shared/terminal/input/terminal-bracketed-paste-text'

type BracketedPasteTerminal = {
  modes: {
    bracketedPasteMode: boolean
  }
}

type PasteTerminal = BracketedPasteTerminal & {
  options: Pick<Terminal['options'], 'ignoreBracketedPasteMode'>
  input: (data: string) => void
  paste: (text: string) => void
}

type PasteTerminalTextOptions = {
  agentInForeground?: boolean
  forceBracketedPaste?: boolean
  windowsInputRecordNewline?: WindowsInputRecordNewline
}

const interruptedBracketedPasteTerminals = new WeakSet<object>()
const bracketedPasteModeOutputTail = new WeakMap<object, string>()
const ESCAPE = '\u001b'
const PARTIAL_MODE_SEQUENCE_RE = /^(?:\[(?:\?[\d;]*)?)?$/
const BRACKETED_PASTE_MODE_SEQUENCE_RE = /^\[\?(?:\d+;)*2004(?:;\d+)*[hl]/
const BRACKETED_PASTE_MODE_TAIL_MAX = 128
const BRACKETED_PASTE_MODE_SEQUENCE_SCAN_MAX = BRACKETED_PASTE_MODE_TAIL_MAX
const LINE_BREAK_RE = /[\r\n]/

function hasBracketedPasteModeSequence(data: string): boolean {
  let escapeIndex = data.indexOf(ESCAPE)
  // Both characters are required by DEC mode 2004. Single-character searches stay cheap in numeric logs.
  if (escapeIndex < 0 || !data.includes('?', escapeIndex) || !data.includes('4', escapeIndex)) {
    return false
  }
  while (escapeIndex !== -1) {
    const sequenceStart = escapeIndex + 1
    if (
      data.charCodeAt(sequenceStart) === 0x5b &&
      BRACKETED_PASTE_MODE_SEQUENCE_RE.test(
        data.slice(sequenceStart, sequenceStart + BRACKETED_PASTE_MODE_SEQUENCE_SCAN_MAX)
      )
    ) {
      return true
    }
    escapeIndex = data.indexOf(ESCAPE, escapeIndex + 1)
  }
  return false
}

export function encodeWindowsInputRecordPasteText(
  text: string,
  newline: WindowsInputRecordNewline
): string {
  const newlineSequence = newline === 'csi-u' ? '\x1b[13;2u' : '\x1b\r'
  let encoded = ''
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '\r') {
      encoded += newlineSequence
      if (text[index + 1] === '\n') {
        index += 1
      }
    } else if (char === '\n') {
      encoded += newlineSequence
    } else {
      encoded += char === ESCAPE ? '\u241b' : char
    }
  }
  return encoded
}

const forcingBracketedPaste = new WeakSet<PasteTerminal>()

export function isBracketedPaste(terminal: PasteTerminal): boolean {
  return terminal.modes.bracketedPasteMode || forcingBracketedPaste.has(terminal)
}

function forceBracketedPaste(terminal: PasteTerminal, text: string): void {
  // Send prebuilt protocol bytes directly; xterm’s DOM/native paste path can defer them.
  forcingBracketedPaste.add(terminal)
  try {
    terminal.input(wrapTerminalBracketedPasteText(text))
  } finally {
    forcingBracketedPaste.delete(terminal)
  }
}

export function markTerminalBracketedPasteInterrupted(terminal: BracketedPasteTerminal): void {
  if (terminal.modes.bracketedPasteMode) {
    interruptedBracketedPasteTerminals.add(terminal)
  }
}

export function observeTerminalBracketedPasteModeOutput(
  terminal: BracketedPasteTerminal,
  data: string
): void {
  if (!interruptedBracketedPasteTerminals.has(terminal)) {
    bracketedPasteModeOutputTail.delete(terminal)
    return
  }
  const previous = bracketedPasteModeOutputTail.get(terminal)
  const combined = previous ? previous + data : data
  if (hasBracketedPasteModeSequence(combined)) {
    interruptedBracketedPasteTerminals.delete(terminal)
    bracketedPasteModeOutputTail.delete(terminal)
    return
  }
  const tail = combined.slice(-BRACKETED_PASTE_MODE_TAIL_MAX)
  const start = tail.lastIndexOf(ESCAPE)
  if (start !== -1) {
    // RegExp last-match state can also retain the input's backing string.
    const suffix = flattenRetainedSlice(tail.slice(start))
    if (PARTIAL_MODE_SEQUENCE_RE.test(suffix.slice(1))) {
      bracketedPasteModeOutputTail.set(terminal, suffix)
      return
    }
  }
  if (previous) {
    bracketedPasteModeOutputTail.delete(terminal)
  }
}

export function pasteTerminalText(
  terminal: PasteTerminal,
  text: string,
  options?: PasteTerminalTextOptions
): void {
  if (options?.windowsInputRecordNewline) {
    // Input-record TUIs treat brackets as keys; modified Enter preserves newlines without submitting.
    terminal.input(encodeWindowsInputRecordPasteText(text, options.windowsInputRecordNewline))
    return
  }
  if (options?.forceBracketedPaste) {
    // Generated image paths must bypass stale Ctrl+C text suppression, even on one line.
    forceBracketedPaste(terminal, text)
    return
  }
  if (!interruptedBracketedPasteTerminals.has(terminal)) {
    terminal.paste(text)
    return
  }
  if (!terminal.modes.bracketedPasteMode) {
    interruptedBracketedPasteTerminals.delete(terminal)
    bracketedPasteModeOutputTail.delete(terminal)
    terminal.paste(text)
    return
  }
  // An agent that survives Ctrl+C never re-sends its paste mode and can truncate long unframed text.
  if (options?.agentInForeground || LINE_BREAK_RE.test(text)) {
    terminal.paste(text)
    return
  }

  const previousIgnoreBracketedPasteMode = terminal.options.ignoreBracketedPasteMode
  // Ctrl+C can leave paste mode stale after process exit; omit unnecessary single-line wrappers to avoid leaks.
  terminal.options.ignoreBracketedPasteMode = true
  try {
    terminal.paste(sanitizeBracketedPasteText(text))
  } finally {
    terminal.options.ignoreBracketedPasteMode = previousIgnoreBracketedPasteMode
  }
}
