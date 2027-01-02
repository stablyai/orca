import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { findTerminalWaitBlockedSignal } from '../../agent-state-rules/blocked-text-layer'
import {
  evaluateAgentStateRules,
  findIdleComposerRow
} from '../../agent-state-rules/agent-state-rules-engine'
import { hasAntigravityComposerBox } from './antigravity-readiness-screen'
import { CHINESE_MENU_TRACE_RE, showsActiveQoderComposer } from './qoder-terminal-readiness'
import type { RuledScreen } from './screen-input-veto'

/** The live text of a caught-up screen that proves the tail's dialog is gone; null keeps the block (#24187, #55072). */
export function liveTextClearingBlockedTail(
  agent: TuiAgent | null,
  { lines: screenLines, alternateScreen }: RuledScreen,
  tailText: string
): string | null {
  const composerRow = findIdleComposerRow(agent, screenLines)
  // A dialog takes the composer's place, so wording above a live composer is finished output (#56830).
  const liveText = screenLines.slice(composerRow ?? 0).join('\n')
  const screen = liveText.toLowerCase()
  if (findTerminalWaitBlockedSignal(screen, { wholeText: true }) !== null) {
    return null
  }
  let tail: string | undefined
  const normalizedTail = () => (tail ??= tailText.toLowerCase())
  const dialogGone =
    composerRow !== null ||
    evaluateAgentStateRules(agent, { readScreenLines: () => screenLines })?.state === 'idle' ||
    (!alternateScreen &&
      findTerminalWaitBlockedSignal(normalizedTail())?.alternateScreenOnly === true) ||
    ((agent === 'qoder' || agent === 'qoder-cn') &&
      !screen.includes("don't trust and exit") &&
      showsActiveQoderComposer(screen.split(CHINESE_MENU_TRACE_RE).at(-1)!) &&
      findTerminalWaitBlockedSignal(normalizedTail(), { ignoreChineseTrust: true }) === null) ||
    ((agent === 'antigravity' || (agent === null && screen.includes('antigravity cli'))) &&
      hasAntigravityComposerBox(screenLines))
  return dialogGone ? liveText : null
}

/** Whether the headless emulator still has queued PTY chunks to apply. */
export function isHeadlessScreenLagging(
  headless: { outputSequence: number } | undefined,
  outputSequence: number
): boolean {
  return headless !== undefined && headless.outputSequence !== outputSequence
}

/** Clear a stale tail block once the caught-up screen proves the dialog was erased, then retire the stale stamp. */
export function readScreenClearingBlockedTail(args: {
  agent: () => TuiAgent | null
  readScreen: () => RuledScreen | null
  tailText: string
  clearStamp: () => void
}): string | null {
  const screen = args.readScreen()
  const liveText = screen && liveTextClearingBlockedTail(args.agent(), screen, args.tailText)
  if (liveText === null) {
    return null
  }
  args.clearStamp()
  return liveText
}
