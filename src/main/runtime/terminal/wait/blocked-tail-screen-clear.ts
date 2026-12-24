import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { findTerminalWaitBlockedSignal } from '../../agent-state-rules/blocked-text-layer'
import { detectTerminalWaitBlockedReason } from './terminal-wait-detection'
import { evaluateAgentStateRules } from '../../agent-state-rules/agent-state-rules-engine'
import { hasAntigravityComposerBox } from './antigravity-readiness-screen'

/** Clear stale tail blockers when a caught-up screen has no blocker and proves the composer is shown (#24187, #55072). */
export function screenClearsBlockedTail(
  agent: TuiAgent | null,
  screenLines: readonly string[]
): boolean {
  const screen = screenLines.join('\n').toLowerCase()
  if (findTerminalWaitBlockedSignal(screen, { wholeText: true }) !== null) {
    return false
  }
  if (evaluateAgentStateRules(agent, { readScreenLines: () => screenLines })?.state === 'idle') {
    return true
  }
  return (
    (agent === 'antigravity' || (agent === null && screen.includes('antigravity cli'))) &&
    hasAntigravityComposerBox(screenLines)
  )
}

/** A retained blocked prompt only vetoes adoption while the caught-up screen still holds it. */
export function retainedPromptBlocks(
  agent: TuiAgent | null | undefined,
  retainedText: string,
  screenLines: readonly string[] | null
): boolean {
  if (detectTerminalWaitBlockedReason(retainedText) === null) {
    return false
  }
  if (screenLines === null) {
    return true
  }
  return !screenClearsBlockedTail(agent ?? null, screenLines)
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
  readScreen: () => { lines: readonly string[] } | null
  clearStamp: () => void
}): string | null {
  const screen = args.readScreen()
  if (!screen || !screenClearsBlockedTail(args.agent(), screen.lines)) {
    return null
  }
  args.clearStamp()
  return screen.lines.join('\n')
}
