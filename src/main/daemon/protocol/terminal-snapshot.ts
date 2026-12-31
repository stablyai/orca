import type { TerminalOscLinkRange } from '#shared/terminal/links/terminal-osc-link-ranges'
import type { TerminalModes } from './terminal-modes'
import type { TerminalOwner } from '#shared/terminal/pty/lifecycle/terminal-owner'
import type { RuntimeTerminalProjection } from '#shared/terminal/runtime/runtime-terminal-contracts'

export type TerminalSnapshotReadOptions = {
  scrollbackRows?: number
  visibleProjection?: true
}

export type TerminalSnapshot = {
  snapshotAnsi: string
  /** Parser tail is already counted by the snapshot sequence and must restore last. */
  pendingEscapeTailAnsi?: string
  /** Normal buffer captured separately while snapshotAnsi holds an alternate buffer. */
  scrollbackAnsi: string
  oscLinks?: TerminalOscLinkRange[]
  rehydrateSequences: string
  /** Live modes and cursor state that can be restored without the alt frame. */
  frameRestoreAnsi?: string
  cwd: string | null
  modes: TerminalModes
  cols: number
  rows: number
  scrollbackLines: number
  lastTitle?: string
  /** Optional because persisted snapshots and older v19 daemons lack it. */
  outputSequence?: number
  /** Ordered shell lifecycle evidence captured at this snapshot boundary. */
  terminalOwner?: TerminalOwner
  /** Cursor move applied between the cold seed and the live process’s first output. */
  historySeedShellPosition?: string
}

export type TerminalVisibleProjectionSnapshot = Pick<
  TerminalSnapshot,
  'cols' | 'rows' | 'cwd' | 'modes' | 'lastTitle' | 'terminalOwner'
> & {
  visibleProjection: RuntimeTerminalProjection
  outputSequence: number
}

export function resumeParserTail(tail: string): string {
  let pending = '\x1b'
  let inEscape = true
  for (let i = 1; i < tail.length; i += 1) {
    const code = tail.charCodeAt(i)
    if (inEscape && ']PX^_'.includes(tail[i])) {
      return pending + tail.slice(i)
    }
    // C0 already ran on the old host. DEL keeps the same prefix without executing it again.
    pending += code < 32 ? '\x7f' : tail[i]
    if (code >= 32 && code !== 127) {
      inEscape = false
    }
  }
  return pending
}
