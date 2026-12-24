import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { findTerminalWaitBlockedSignal } from '../../agent-state-rules/blocked-text-layer'
import { evaluateAgentStateRules } from '../../agent-state-rules/agent-state-rules-engine'
import { hasAntigravityComposerBox } from './antigravity-readiness-screen'
import type { RuledScreen } from './screen-input-veto'

/** Clear stale tail blockers when a caught-up screen has no blocker and proves the dialog is gone (#24187, #55072). */
export function screenClearsBlockedTail(
  agent: TuiAgent | null,
  { lines: screenLines, alternateScreen }: RuledScreen,
  tailText: string
): boolean {
  const screen = screenLines.join('\n').toLowerCase()
  if (findTerminalWaitBlockedSignal(screen, { wholeText: true }) !== null) {
    return false
  }
  if (evaluateAgentStateRules(agent, { readScreenLines: () => screenLines })?.state === 'idle') {
    return true
  }
  if (
    !alternateScreen &&
    findTerminalWaitBlockedSignal(tailText.toLowerCase())?.alternateScreenOnly
  ) {
    return true
  }
  return (
    (agent === 'antigravity' || (agent === null && screen.includes('antigravity cli'))) &&
    hasAntigravityComposerBox(screenLines)
  )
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
  if (!screen || !screenClearsBlockedTail(args.agent(), screen, args.tailText)) {
    return null
  }
  args.clearStamp()
  return screen.lines.join('\n')
}
