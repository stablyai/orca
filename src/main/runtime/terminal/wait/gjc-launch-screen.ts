import type { RuntimeTerminalWaitBlockedReason } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { isCurrentCommandStatus } from '../input/terminal-command-paint-record'
import { readTuiIdleTail } from './tui-idle-wait-text'
import { detectTerminalWaitBlockedReason, readBlockedReasonOfTail } from './terminal-wait-detection'
import type { TuiIdleEvidenceSource } from './tui-idle-evidence-source'

const COMPOSER_PREFIX = new RegExp(String.raw`^\s*\u2502\s*>\s*$`)
const COMPOSER_PLACEHOLDER = new RegExp(
  String.raw`^\s*Type your message(?:\.\.\.|\u2026)(?:\s+[^\u2502]+)?\s*\u2502\s*$`
)
const COMPOSER_FOOT = new RegExp(String.raw`^\s*\u2570\u2500+\u256f\s*$`)
const SETUP_SCREEN =
  /Choose your interface language|Frictionless onboarding|Apply the previewed onboarding action\?/i

export function isGjcSetupScreen(lines: readonly string[] | undefined): boolean {
  return lines?.some((line) => SETUP_SCREEN.test(line)) === true
}

/** A fresh GJC composer must belong to this command and come from a caught-up, quiet viewport. */
export function readGjcLaunchScreen(
  source: TuiIdleEvidenceSource,
  pty: RuntimePtyWorktreeRecord,
  quietMs = source.quiescenceMs
): 'ready' | RuntimeTerminalWaitBlockedReason | null {
  if (pty.launchAgent !== 'gajae-code' || !pty.connected) {
    return null
  }
  const tailBlocked = readBlockedReasonOfTail(readTuiIdleTail(pty, 'gajae-code'))
  const paint = pty.commandPaint
  if (
    pty.lastAgentStatus !== 'idle' ||
    !isCurrentCommandStatus(pty, pty.lastOscTitleEpochMs) ||
    !paint?.hasPainted() ||
    !paint.hasQuietGjcScreen(Date.now(), quietMs)
  ) {
    return tailBlocked
  }
  const screen = source.readCaughtUpRuledScreen?.(pty.ptyId)
  if (!screen) {
    return tailBlocked
  }
  const { lines } = screen
  if (isGjcSetupScreen(lines)) {
    return null
  }
  const blocked = detectTerminalWaitBlockedReason(lines.join('\n'))
  if (blocked) {
    return blocked
  }
  const last = lines.findLastIndex((line) => line.trim().length > 0)
  if (last >= 1 && COMPOSER_FOOT.test(lines[last])) {
    // GJC prints width-dependent action hints after the placeholder; its caret still sits at the start.
    const cursor = source.readCursorLineContext?.(pty.ptyId, 0)
    if (
      cursor &&
      COMPOSER_PREFIX.test(cursor.beforeCursor) &&
      COMPOSER_PLACEHOLDER.test(cursor.rawAfterCursor) &&
      cursor.rows[0]?.trimEnd() === lines[last - 1].trimEnd()
    ) {
      // A caught-up empty composer clears a dismissed dialog that survives only in the tail.
      return 'ready'
    }
  }
  return tailBlocked
}
