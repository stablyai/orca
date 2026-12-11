import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { resolveTerminalTitlePolicyAgentType } from '../../../../shared/agent-status/title/terminal-title-agent-type'
import type { TrustedTerminalScreen } from '../output/restored-agent-dialog-screen'
import { hasAntigravityPermissionDialog } from './antigravity-permission-prompt'
import { hasAntigravityFeedbackSurvey } from './antigravity-readiness-screen'

export type AntigravityDeliveryScreenHold =
  | 'prompt'
  | 'feedback-survey'
  | 'restoring'
  | 'unsettled'
  | null

/** True when a PTY runs Antigravity via launch authority, live foreground, or title before discovery. */
export function isAntigravityMailGuardTarget(args: {
  paneAgent: TerminalAgent | null
  foregroundAgent: TerminalAgent | null | undefined
  title: string | null | undefined
}): boolean {
  if (args.paneAgent === 'antigravity' || args.foregroundAgent === 'antigravity') {
    return true
  }
  if (args.paneAgent !== null) {
    return false
  }
  return Boolean(args.title && resolveTerminalTitlePolicyAgentType(args.title) === 'antigravity')
}

/** Affirmative check: true only when a caught-up trusted screen visibly shows an agy permission prompt. */
export function isAntigravityConfirmedPermissionScreen(
  screen: TrustedTerminalScreen | null
): boolean {
  return screen !== null && hasAntigravityPermissionDialog(screen.lines)
}

/** Fail-closed delivery screen gate for agy: wake text contains '1', which accepts option 1 immediately. */
export function evaluateAntigravityDeliveryScreenHold(args: {
  screen: TrustedTerminalScreen | null
  providerSnapshotPreferred: boolean
  hydrationPending: boolean
}): AntigravityDeliveryScreenHold {
  const { screen } = args
  if (!screen || !screen.lines.some((line) => line.trim() !== '')) {
    return args.providerSnapshotPreferred || args.hydrationPending ? 'restoring' : 'unsettled'
  }
  if (hasAntigravityPermissionDialog(screen.lines)) {
    return 'prompt'
  }
  return hasAntigravityFeedbackSurvey(screen.lines) ? 'feedback-survey' : null
}
