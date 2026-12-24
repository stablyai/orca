import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START
} from '../../shared/terminal/input/terminal-bracketed-paste-text'
import { TERMINAL_INPUT_CHUNK_MAX_BYTES } from '../../shared/terminal/input/terminal-input'

const CONPTY_READ_BYTES = 4096

function splitConptyPaste(data: string): boolean {
  if (
    data.length > TERMINAL_INPUT_CHUNK_MAX_BYTES ||
    !data.startsWith(BRACKETED_PASTE_START) ||
    !data.endsWith(BRACKETED_PASTE_END)
  ) {
    return false
  }
  const bytes = Buffer.byteLength(data)
  const endOffset = (bytes - BRACKETED_PASTE_END.length) % CONPTY_READ_BYTES
  return (
    bytes <= TERMINAL_INPUT_CHUNK_MAX_BYTES &&
    CONPTY_READ_BYTES - endOffset <= 2 &&
    data.indexOf('\x1b', BRACKETED_PASTE_START.length) === data.length - BRACKETED_PASTE_END.length
  )
}

// ConPTY can type the closing marker literally if a 4 KiB read ends in ESC or ESC [.
export function writeNativePty(proc: { write(data: string): void }, data: string): void {
  if (
    process.platform === 'win32' &&
    !('isRustPtyHost' in proc && proc.isRustPtyHost) &&
    splitConptyPaste(data)
  ) {
    proc.write(BRACKETED_PASTE_START)
    proc.write(data.slice(BRACKETED_PASTE_START.length))
    return
  }
  proc.write(data)
}
