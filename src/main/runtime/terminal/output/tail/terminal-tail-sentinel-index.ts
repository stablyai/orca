import { terminalWaitBlockedSentinelRe } from '../../../agent-state-rules/blocked-text-layer'
import { TerminalLineRing } from './terminal-line-ring'
import type { TerminalTailLineSource } from './terminal-tail-state'
import {
  getTerminalTailSentinelFullScanCount,
  incrementTerminalTailSentinelFullScanCount
} from './terminal-ring-sentinel-index'

export { getTerminalTailSentinelFullScanCount }

/** Cache sentinel positions for plain-array callers; TerminalLineRing uses TerminalRingSentinelIndex. */
const sentinelMatchesByTailLines = new WeakMap<
  readonly string[],
  { sentinel: RegExp; matches: number[] }
>()

/** Ascending indices of sentinel-matching lines; O(1) on rings, cached per array identity otherwise. */
export function getTerminalTailSentinelMatches(lines: TerminalTailLineSource): readonly number[] {
  if (lines instanceof TerminalLineRing) {
    return lines.getSentinelMatchIndices()
  }
  const sentinel = terminalWaitBlockedSentinelRe()
  const cached = sentinelMatchesByTailLines.get(lines)
  if (cached?.sentinel === sentinel) {
    return cached.matches
  }
  incrementTerminalTailSentinelFullScanCount()
  const matches: number[] = []
  for (let index = 0; index < lines.length; index += 1) {
    if (sentinel.test(lines[index]!)) {
      matches.push(index)
    }
  }
  sentinelMatchesByTailLines.set(lines, { sentinel, matches })
  return matches
}

export function tailMayContainBlockedSignal(lines: TerminalTailLineSource): boolean {
  if (lines instanceof TerminalLineRing) {
    return lines.hasSentinelMatch()
  }
  return getTerminalTailSentinelMatches(lines).length > 0
}
