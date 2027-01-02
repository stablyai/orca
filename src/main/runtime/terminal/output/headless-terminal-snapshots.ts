import type { TerminalBufferKind } from '#shared/terminal/predictive-echo/contracts'
import { RESET_BRACKETED_PASTE } from '#shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import type { TerminalOscLinkRange } from '#shared/terminal/links/terminal-osc-link-ranges'
import type { TerminalColorState } from '#shared/terminal/protocol/queries/terminal-view-attributes'
import { parseTerminalKittyKeyboardFlags } from '#shared/terminal/protocol/input-modes/terminal-kitty-keyboard-flags'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import type { TrackedTerminalTitles } from './tracked-terminal-titles'
import type { TerminalCwdTracker } from './terminal-cwd-tracker'
import type { HeadlessTerminalRetention } from './headless-terminal-retention'

export type HeadlessTerminalBuffer = {
  data: string
  cols: number
  rows: number
  cwd?: string | null
  lastTitle?: string
  seq?: number
  source?: 'headless'
  oscLinks?: TerminalOscLinkRange[]
  alternateScreen?: boolean
  scrollbackAnsi?: string
  kittyKeyboardFlags?: number
  terminalOwner?: 'shell'
  // Restore dangling escapes last, after resets, so the next live chunk completes them (#7329).
  pendingEscapeTailAnsi?: string
}

/** Reads a terminal back out of its headless model: its screen, colors and placeholder images. */
export class HeadlessTerminalSnapshots {
  constructor(
    private readonly live: ReadonlyMap<string, RuntimeHeadlessTerminal>,
    private readonly retention: HeadlessTerminalRetention,
    private readonly titles: TrackedTerminalTitles,
    private readonly terminalCwds: TerminalCwdTracker
  ) {}

  async serialize(
    ptyId: string,
    opts: { scrollbackRows?: number; includeEmpty?: boolean } = {}
  ): Promise<HeadlessTerminalBuffer | null> {
    const state = this.retention.readable(ptyId)
    if (!state) {
      return null
    }
    await state.writeChain
    await state.ownership.settle()
    // Capture image and applied progress in the same ordered operation as parsing.
    const completion = state.writeChain.then(() => {
      if (state.emulator.hasWriteGap || this.retention.readable(ptyId) !== state) {
        return null
      }
      // Why: normal history is separated from an active alternate frame, so the
      // caller's scrollback policy can be honored without painting it into alt.
      const scrollbackRows = opts.scrollbackRows ?? 0
      const snapshot = state.emulator.getSnapshot({ scrollbackRows })
      state.placeholderImages.markSnapshot(state.outputSequence)
      const terminalOwner = state.ownership.owner
      const pendingEscapeTailAnsi =
        state.rendererSeedSeq !== undefined
          ? state.rendererSeedEscapeTail
          : snapshot.pendingEscapeTailAnsi
      // A live reattach can reuse an xterm with the opposite paste mode. Reassert the
      // negotiated state after the frame, even if replay skips the normal-buffer prefix.
      const image = snapshot.rehydrateSequences + snapshot.snapshotAnsi
      const paste = snapshot.modes?.bracketedPaste
      const pasteModeAnsi = paste === undefined ? '' : paste ? '\x1b[?2004h' : RESET_BRACKETED_PASTE
      // A reset alone restores live input state but must not outrank a provider's retained image.
      const data = image + pasteModeAnsi
      // Width-mismatch replay writes frameRestoreAnsi instead of data; that frame enables paste but does not clear it.
      const frameRestoreAnsi = snapshot.frameRestoreAnsi
        ? snapshot.frameRestoreAnsi + pasteModeAnsi
        : snapshot.frameRestoreAnsi
      return image.length > 0 || opts.includeEmpty === true
        ? this.titles.preferForSnapshot(ptyId, {
            data,
            frameRestoreAnsi,
            cols: snapshot.cols,
            rows: snapshot.rows,
            cwd: snapshot.cwd ?? this.terminalCwds.cwdOf(ptyId),
            lastTitle: snapshot.lastTitle,
            seq: state.outputSequence,
            source: 'headless' as const,
            oscLinks: snapshot.oscLinks,
            scrollbackAnsi: snapshot.scrollbackAnsi,
            // Capture flags at the image's stream position to prevent duplicate/out-of-order replay pushes and pops.
            ...(parseTerminalKittyKeyboardFlags(snapshot.modes?.kittyKeyboardFlags) !== undefined
              ? { kittyKeyboardFlags: snapshot.modes.kittyKeyboardFlags }
              : {}),
            ...(terminalOwner ? { terminalOwner } : {}),
            // Alt snapshots must preserve xterm history used for TUI scroll-up after tab return.
            alternateScreen: snapshot.modes?.alternateScreen ?? state.emulator.isAlternateScreen,
            // Do not fold into data: the restorer's later reset would abort this partial escape.
            pendingEscapeTailAnsi
          })
        : null
    })
    state.writeChain = completion.then(
      () => {},
      () => {}
    )
    return completion
  }

  /** OSC color state of this PTY's model, which alone sees this host's theme pushes; undefined when unknown. */
  readColorState(ptyId: string, parsedThroughSeq: number): TerminalColorState | undefined {
    const state = this.retention.readable(ptyId)
    // Why not await writeChain: a reveal must not wait for main to parse a flood backlog.
    // A lagging model may hold older colors than the pane painted before hiding; unknown keeps the pane's.
    return state && !state.emulator.hasWriteGap && state.outputSequence >= parsedThroughSeq
      ? state.emulator.colorState
      : undefined
  }

  /** Awaits a seed's images but no later output; an image still in a parse backlog stays blank. */
  async readPlaceholderImageCommands(
    ptyId: string,
    imageIds: ReadonlySet<number>,
    screen: TerminalBufferKind,
    paintedSeq?: number
  ): Promise<string[]> {
    const state = this.live.get(ptyId)
    await state?.imagesSeeded
    // A model that took over meanwhile holds images for other text.
    return state && this.live.get(ptyId) === state
      ? state.placeholderImages.replayCommands(imageIds, screen, paintedSeq)
      : []
  }
}
