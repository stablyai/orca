import type { TerminalKittyKeyboardModeTracker } from '../../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
import { parseTerminalKittyKeyboardFlags } from '../../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import {
  ABORT_TRUNCATED_CONTROL_STRING,
  buildKittyKeyboardRestore
} from '../../../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import type {
  TerminalPreviewReplayChunk,
  TerminalPreviewSnapshot
} from '../../../../../../shared/terminal/replay/terminal-preview'

/** Restore proven kitty flags after kitty-free snapshot ANSI; remain synchronous so events cannot observe the temporary reset. */
export function replayPreviewConnectionSnapshot(args: {
  snapshot: TerminalPreviewSnapshot
  replaceExisting: boolean
  replay: TerminalPreviewReplayChunk[]
  kittyKeyboardModes: TerminalKittyKeyboardModeTracker
  /** Scans the chunk into the mirror and queues it for xterm. */
  write: (chunk: string, live: boolean) => void
}): void {
  const { snapshot, kittyKeyboardModes } = args
  // Why: carry only live-proven flags across a flagless resync; a fresh mirror's zero is ungrounded.
  const provenFlags =
    parseTerminalKittyKeyboardFlags(snapshot.kittyKeyboardFlags) ??
    (kittyKeyboardModes.hasProvenBaseline ? kittyKeyboardModes.snapshotFlags : undefined)
  kittyKeyboardModes.resetForSnapshot()
  if (args.replaceExisting) {
    // terminal.reset() leaves the parser inside any unfinished control string.
    args.write(ABORT_TRUNCATED_CONTROL_STRING, false)
  }
  if (snapshot.scrollbackAnsi) {
    args.write(snapshot.scrollbackAnsi, false)
  }
  if (snapshot.data) {
    args.write(snapshot.data, false)
  }
  // Why as bytes: the popout xterm must parse the same restore its mirror scans.
  args.write(buildKittyKeyboardRestore(provenFlags), false)
  if (snapshot.pendingEscapeTailAnsi) {
    args.write(snapshot.pendingEscapeTailAnsi, false)
  }
  for (const chunk of args.replay) {
    args.write(chunk.data, chunk.mode === 'live')
  }
}
