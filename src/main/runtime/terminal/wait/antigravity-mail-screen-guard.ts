import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { resolveTerminalTitlePolicyAgentType } from '../../../../shared/agent-status/title/terminal-title-agent-type'
import { isCurrentFirstPartyReport } from '../input/terminal-command-paint-record'
import type { TrustedTerminalScreen } from '../output/trusted-terminal-screens'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { hasAntigravityInteractiveDialog } from './antigravity-permission-prompt'
import { hasAntigravityFeedbackSurvey } from './antigravity-readiness-screen'
import { hasFreshWorkingFirstPartyStatus } from './tui-idle-evidence'
import {
  classifyAntigravityHookPermissionState,
  isAntigravityComposerAcceptingInputScreen,
  isAntigravityIdleComposerTrustedScreen,
  type HookTurnRowRead
} from './tui-idle-hook-lane'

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

/** Affirmative check: true only when a caught-up trusted screen visibly shows an agy permission or question picker. */
export function isAntigravityConfirmedPermissionScreen(
  screen: TrustedTerminalScreen | null
): boolean {
  return screen !== null && hasAntigravityInteractiveDialog(screen.lines)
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
  if (hasAntigravityInteractiveDialog(screen.lines)) {
    return 'prompt'
  }
  return hasAntigravityFeedbackSurvey(screen.lines) ? 'feedback-survey' : null
}

/** True when an Antigravity pane's only permission wait is OSC blocked:permission/question with no open
 *  feedback hook and the trusted screen shows an idle (or post-paste accepting) composer without a dialog. */
export function isAntigravityOscWaitClearedByScreen(args: {
  pty: RuntimePtyWorktreeRecord | undefined
  hookJoin: Pick<HookTurnRowRead, 'handles' | 'paneKeys' | 'hookRows'> | null
  respawnedAt: number | undefined
  screenLines: readonly string[] | null | undefined
  ignoreStaleness?: boolean
  allowOccupiedComposer?: boolean
}): boolean {
  const { pty, hookJoin, respawnedAt, screenLines, ignoreStaleness, allowOccupiedComposer } = args
  if (!pty) {
    return false
  }
  const hookPermission = hookJoin
    ? classifyAntigravityHookPermissionState(
        {
          agent: 'antigravity',
          handles: hookJoin.handles,
          paneKeys: hookJoin.paneKeys,
          hookRows: hookJoin.hookRows,
          launchToken: pty.launchToken,
          launchArgs: pty.launchConfig?.agentArgs,
          respawnedAt
        },
        { ignoreStaleness }
      )
    : 'none'
  if (hookPermission === 'hook') {
    return false
  }
  const firstParty = pty.lastExplicitAgentStatus ?? null
  const currentFirstParty =
    firstParty && isCurrentFirstPartyReport(pty, firstParty) ? firstParty : null
  if (currentFirstParty?.state === 'blocked') {
    return false
  }
  if (hookPermission !== 'osc-turn-wait' && currentFirstParty?.state !== 'waiting') {
    return false
  }
  return allowOccupiedComposer
    ? isAntigravityComposerAcceptingInputScreen(screenLines)
    : isAntigravityIdleComposerTrustedScreen(screenLines)
}

/** Structured signal check for Antigravity: OSC 7501 waiting/non-auth block or fresh hook permission row. */
export function hasAntigravityInteractiveSignalHold(args: {
  pty: RuntimePtyWorktreeRecord | undefined
  getHookJoin: () => Pick<HookTurnRowRead, 'handles' | 'paneKeys' | 'hookRows'> | null
  respawnedAt: number | undefined
  readTrustedScreen?: () => TrustedTerminalScreen | null
  allowOccupiedComposer?: boolean
}): boolean {
  const { pty, getHookJoin, respawnedAt, readTrustedScreen, allowOccupiedComposer } = args
  if (!pty) {
    return false
  }
  const hookJoin = getHookJoin()
  const hookPermission = hookJoin
    ? classifyAntigravityHookPermissionState({
        agent: 'antigravity',
        handles: hookJoin.handles,
        paneKeys: hookJoin.paneKeys,
        hookRows: hookJoin.hookRows,
        launchToken: pty.launchToken,
        launchArgs: pty.launchConfig?.agentArgs,
        respawnedAt
      })
    : 'none'
  if (hookPermission === 'hook') {
    return true
  }
  const firstParty = pty.lastExplicitAgentStatus ?? null
  let hasOscTurnWait = hookPermission === 'osc-turn-wait'
  if (
    firstParty &&
    isCurrentFirstPartyReport(pty, firstParty) &&
    hasFreshWorkingFirstPartyStatus(firstParty)
  ) {
    if (firstParty.state === 'blocked') {
      return firstParty.programSignInRequiredSince === undefined
    }
    if (firstParty.state === 'waiting') {
      hasOscTurnWait = true
    }
  }
  if (!hasOscTurnWait) {
    return false
  }
  const screenLines = readTrustedScreen?.()?.lines
  return !(allowOccupiedComposer
    ? isAntigravityComposerAcceptingInputScreen(screenLines)
    : isAntigravityIdleComposerTrustedScreen(screenLines))
}
