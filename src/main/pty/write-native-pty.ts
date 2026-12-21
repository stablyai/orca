import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START
} from '../../shared/terminal/input/terminal-bracketed-paste-text'
import { iterateTerminalInputChunks } from '../../shared/terminal/input/terminal-input'
import { MAX_WRITE_CHUNK_BYTES } from './rust-pty-host/rust-pty-wire'

const CONPTY_READ_BYTES = 4096
const MAX_FRAME_BYTES = MAX_WRITE_CHUNK_BYTES + BRACKETED_PASTE_START.length

// ConPTY can type the rest of a closing marker literally if a read ends in ESC or ESC [.
export function conptyPastePrefixLength(data: string, byteLength?: number): number {
  if (
    process.platform !== 'win32' ||
    data.length > MAX_FRAME_BYTES ||
    !data.startsWith(BRACKETED_PASTE_START) ||
    !data.endsWith(BRACKETED_PASTE_END)
  ) {
    return 0
  }
  const bytes = byteLength ?? Buffer.byteLength(data)
  const endOffset = (bytes - BRACKETED_PASTE_END.length) % CONPTY_READ_BYTES
  return bytes <= MAX_FRAME_BYTES &&
    CONPTY_READ_BYTES - endOffset <= 2 &&
    data.indexOf('\x1b', BRACKETED_PASTE_START.length) === data.length - BRACKETED_PASTE_END.length
    ? BRACKETED_PASTE_START.length
    : 0
}

// One provider admission keeps a window move or a phone taking over from stranding a paste.
export function iteratePtyWriteChunks(data: string, ptyId: string) {
  const whole = conptyPastePrefixLength(data) > 0 && !ptyId.startsWith('ssh:')
  return iterateTerminalInputChunks(data, whole ? MAX_FRAME_BYTES : undefined)
}

export function writeNativePty(proc: { write(data: string): void }, data: string): void {
  // The Rust host admits the whole paste before splitting its Windows write slices.
  if (process.platform === 'win32' && !('isRustPtyHost' in proc && proc.isRustPtyHost)) {
    const prefix = conptyPastePrefixLength(data)
    if (prefix) {
      proc.write(data.slice(0, prefix))
      proc.write(data.slice(prefix))
      return
    }
  }
  proc.write(data)
}
