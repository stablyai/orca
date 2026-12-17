import { advancePartialEscapeTail } from '../../../../shared/terminal/protocol/escape/terminal-partial-escape-tail'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import type { PreScannedHeadlessTerminalChunk } from './pty-chunk-osc-title-prescan'

/** A snapshot paints cells, so restore any unfinished escape before the first uncovered byte. */
export function outputBeyondHeadlessSeed(
  state: RuntimeHeadlessTerminal,
  data: string,
  sequence: number,
  scan?: PreScannedHeadlessTerminalChunk
): { data: string; escapeTail?: string } | 'covered' | 'unmappable' {
  const seed = state.seedCoverage
  if (!seed) {
    return { data }
  }
  if (sequence <= seed.seq) {
    if (sequence === seed.seq && seed.escapeTail === undefined) {
      seed.escapeTail = scan?.escapeTail?.after ?? advancePartialEscapeTail('', data)
    }
    return 'covered'
  }
  state.seedCoverage = undefined
  const rawLength = scan?.rawLength ?? data.length
  const covered = seed.seq - (sequence - rawLength)
  if (covered <= 0) {
    return { data, escapeTail: seed.escapeTail ?? scan?.escapeTail?.before }
  }
  // Transformed PTY text has no per-character mapping back to its raw sequence.
  if (scan?.transformed || rawLength !== data.length) {
    return 'unmappable'
  }
  return {
    data: data.slice(covered),
    escapeTail:
      seed.escapeTail ??
      advancePartialEscapeTail(scan?.escapeTail?.before ?? '', data.slice(0, covered))
  }
}

/** Keep the live chain and its queued suffix even when an incomplete mirror needs a fresh grid. */
export async function applyRendererSeed(
  state: RuntimeHeadlessTerminal,
  rendered: {
    data: string
    cols: number
    rows: number
    seq?: number
    pendingEscapeTailAnsi?: string
    kittyKeyboardFlags?: number
  },
  grid: { cols: number; rows: number } | null,
  current: () => boolean
): Promise<boolean> {
  const escapeTail =
    rendered.pendingEscapeTailAnsi ??
    (rendered.seq === state.outputSequence
      ? (state.seedCoverage?.escapeTail ?? state.emulator.partialEscapeTailAnsi)
      : undefined)
  const emulator = state.createEmulator(rendered.cols, rendered.rows)
  try {
    await emulator.write(rendered.data)
    if (rendered.seq !== undefined && rendered.kittyKeyboardFlags !== undefined) {
      await emulator.applyKittyKeyboardFlags(rendered.kittyKeyboardFlags)
    }
    if (!current()) {
      emulator.dispose()
      return false
    }
    if (grid) {
      emulator.resize(grid.cols, grid.rows)
    }
  } catch (error) {
    emulator.dispose()
    throw error
  }
  state.emulator.dispose()
  state.emulator = emulator
  state.launchUnexpectedComposerCache = undefined
  state.unrepaintedReflowGrid = undefined
  state.seedCoverage = rendered.seq === undefined ? undefined : { seq: rendered.seq, escapeTail }
  state.outputSequence = rendered.seq ?? 0
  state.ownership.seedOwner(undefined, { alternateScreen: emulator.isAlternateScreen })
  return true
}
