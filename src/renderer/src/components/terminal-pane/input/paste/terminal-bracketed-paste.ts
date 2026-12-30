import type { WindowsInputRecordNewline } from './terminal-paste-model'
import { wrapTerminalBracketedPasteText } from '../../../../../../shared/terminal/input/terminal-bracketed-paste-text'

type PasteTerminal = {
  input: (data: string) => void
  paste: (text: string) => void
}

type PasteTerminalTextOptions = {
  forceBracketedPaste?: boolean
  windowsInputRecordNewline?: WindowsInputRecordNewline
}

const ESCAPE = '\u001b'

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

function forceBracketedPaste(terminal: PasteTerminal, text: string): void {
  // Send prebuilt protocol bytes directly; xterm’s DOM/native paste path can defer them.
  terminal.input(wrapTerminalBracketedPasteText(text))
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
    forceBracketedPaste(terminal, text)
    return
  }
  terminal.paste(text)
}
