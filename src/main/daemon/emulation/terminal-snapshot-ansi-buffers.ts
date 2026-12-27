import type { TerminalModes } from '../protocol/terminal-modes'
import { splitAtAlternateScreenEntry } from '../../../shared/terminal/protocol/escape/terminal-alternate-screen-split'
import { CLOSE_OSC_LINK } from '#shared/terminal/replay/terminal-serialize-absolute-cursor'

// The two buffers can be replayed independently into a pane with a stale hyperlink.
function resetLink(ansi: string): string {
  return ansi ? `${CLOSE_OSC_LINK}${ansi}` : ''
}

export function splitTerminalSnapshotAnsi(
  snapshotAnsi: string,
  modes: TerminalModes
): { snapshotAnsi: string; scrollbackAnsi: string } {
  const split = modes.alternateScreen ? splitAtAlternateScreenEntry(snapshotAnsi) : null
  if (!split) {
    return { snapshotAnsi: resetLink(snapshotAnsi), scrollbackAnsi: '' }
  }
  // Keep normal-buffer replay separate; rehydrateSequences owns the alternate-screen transition.
  return {
    scrollbackAnsi: resetLink(split.normalAnsi),
    snapshotAnsi: resetLink(split.alternateAnsi)
  }
}
