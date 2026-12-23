import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { resolveTerminalTitlePolicyAgentType } from '../../../../shared/agent-status/title/terminal-title-agent-type'
import { isCurrentFirstPartyReport } from '../input/terminal-command-paint-record'
import type { TrustedTerminalScreen } from '../output/restored-agent-dialog-screen'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { hasAntigravityInteractiveDialog } from './antigravity-permission-prompt'
import { hasAntigravityFeedbackSurvey } from './antigravity-readiness-screen'
import { hasFreshWorkingFirstPartyStatus } from './tui-idle-evidence'
import { hasFreshHookPermissionState, type HookTurnRowRead } from './tui-idle-hook-lane'

export type AntigravityDeliveryScreenHold =
  | 'prompt'
  | 'feedback-survey'
  | 'overlay'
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

/** Affirmative check: true only when a caught-up trusted screen visibly shows an agy permission or question picker. */
export function isAntigravityConfirmedPermissionScreen(
  screen: TrustedTerminalScreen | null
): boolean {
  return screen !== null && hasAntigravityInteractiveDialog(screen.lines)
}

// Enter accepts a selection. Only the bottom rows count because transcripts can quote the hints.
const PICKER_FOOTER = new RegExp(
  String.raw`^(?:Keyboard:)?\u2191\/\u2193Navigate(?:\u00b7|\u2190\/\u2192Effort)enterSelect(?:\u00b7tabComplete|escGoBack)$`,
  'i'
)

function hasPickerFooter(lines: readonly string[], bottom: number): boolean {
  let footer = ''
  // The model picker hint spans four rows at 20 columns.
  for (let i = bottom; i >= Math.max(0, bottom - 3); i--) {
    footer = lines[i].replace(/\s/g, '') + footer
    if (PICKER_FOOTER.test(footer)) {
      return true
    }
  }
  return false
}

/** Fail-closed delivery screen gate for agy: wake text contains '1', which accepts option 1 immediately. */
export function evaluateAntigravityDeliveryScreenHold(args: {
  screen: TrustedTerminalScreen | null
  providerSnapshotPreferred: boolean
  hydrationPending: boolean
}): AntigravityDeliveryScreenHold {
  const { screen } = args
  const bottom = screen?.lines.findLastIndex((line) => line.trim() !== '') ?? -1
  if (!screen || bottom === -1) {
    return args.providerSnapshotPreferred || args.hydrationPending ? 'restoring' : 'unsettled'
  }
  if (hasAntigravityInteractiveDialog(screen.lines)) {
    return 'prompt'
  }
  if (hasPickerFooter(screen.lines, bottom)) {
    return 'overlay'
  }
  return hasAntigravityFeedbackSurvey(screen.lines) ? 'feedback-survey' : null
}

/** Structured signal check for Antigravity: OSC 7501 waiting/non-auth block or fresh hook permission row. */
export function hasAntigravityInteractiveSignalHold(args: {
  pty: RuntimePtyWorktreeRecord | undefined
  getHookJoin: () => Pick<HookTurnRowRead, 'handles' | 'paneKeys' | 'hookRows'> | null
  respawnedAt: number | undefined
}): boolean {
  const { pty, getHookJoin, respawnedAt } = args
  if (!pty) {
    return false
  }
  const firstParty = pty.lastExplicitAgentStatus ?? null
  if (
    firstParty &&
    isCurrentFirstPartyReport(pty, firstParty) &&
    hasFreshWorkingFirstPartyStatus(firstParty)
  ) {
    if (firstParty.state === 'blocked' && firstParty.programSignInRequiredSince !== undefined) {
      return false
    }
    if (firstParty.state === 'waiting' || firstParty.state === 'blocked') {
      return true
    }
  }
  const hookJoin = getHookJoin()
  return (
    !!hookJoin &&
    hasFreshHookPermissionState({
      agent: 'antigravity',
      handles: hookJoin.handles,
      paneKeys: hookJoin.paneKeys,
      hookRows: hookJoin.hookRows,
      launchToken: pty.launchToken,
      launchArgs: pty.launchConfig?.agentArgs,
      respawnedAt
    })
  )
}
