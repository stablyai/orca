import { RESET_BRACKETED_PASTE } from '#shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import {
  stripAnsiEscapeSequences,
  TERMINAL_CONTROL_CHARACTER_PATTERN
} from '../../../../../shared/terminal/protocol/escape/ansi-escape-sequences'

/** Only printable snapshot content can authorize permanent baseline dedup; imageless coverage claims must preserve redelivery as the remaining copy of those bytes (STA-5179). */
export function restoredSnapshotPaintsPrintableContent(snapshot: {
  data?: string
  scrollbackAnsi?: string
}): boolean {
  return hasPrintableContent(snapshot.data) || hasPrintableContent(snapshot.scrollbackAnsi)
}

function hasPrintableContent(value: string | undefined): boolean {
  if (!value) {
    return false
  }
  return (
    stripAnsiEscapeSequences(value).replace(TERMINAL_CONTROL_CHARACTER_PATTERN, '').trim().length >
    0
  )
}

/** A paste reset can accompany a blank live model. It must not authorize clearing local history. */
export function snapshotCarriesNoImage(snapshot: {
  data: string
  alternateScreen?: boolean
  scrollbackAnsi?: string
}): boolean {
  return (
    snapshot.alternateScreen !== true &&
    (snapshot.data === '' || snapshot.data === RESET_BRACKETED_PASTE) &&
    !snapshot.scrollbackAnsi
  )
}
