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
    return { data, escapeTail: seed.escapeTail }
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
