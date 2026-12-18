import {
  codexDestinationAccountKey,
  resolveCodexBulkRuntimeLaneKey
} from '@/components/status-bar/accounts/codex-restart-status-summary'
import { resolveAgentAccountRestartResumeStartup } from '@/lib/agent-session/accounts/agent-account-restart-startup'
import { isLocalCodexSelectionLaneKey } from '@/lib/agent-session/accounts/codex-pane-selection-lane'
import { classifyPaneLocalIdleState } from '@/lib/provider-accounts/account-switch-smart-sessions'
import type { AppState } from '@/store/types'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { LocatedCodexPane } from './detached/located-codex-pane'

function readSettingsActiveCodexAccountIdForLane(
  settings: NonNullable<AppState['settings']>,
  selectionLaneKey: string
): string | null {
  if (selectionLaneKey === 'host') {
    return (
      settings.activeCodexManagedAccountIdsByRuntime?.host ??
      settings.activeCodexManagedAccountId ??
      null
    )
  }
  if (selectionLaneKey.startsWith('wsl:')) {
    return settings.activeCodexManagedAccountIdsByRuntime?.wsl?.[selectionLaneKey.slice(4)] ?? null
  }
  return null
}

/** Claim-time guard for mounted and detached Codex restart executors; preserves legacy non-bulk restarts. */
export function verifyCodexBulkRestartConsentAtClaim(
  state: AppState,
  args: {
    ptyId: string
    worktreeId: string
    tabId: string
    leafId: string | null
    startupCwd: string | null
    shellOverride?: string
  }
): { allowed: boolean; focusOnRestart: boolean } {
  const notice = state.codexRestartNoticeByPtyId[args.ptyId]
  const consent = notice?.restartConsent
  if (!consent) {
    return { allowed: true, focusOnRestart: true }
  }
  if (
    args.ptyId !== consent.originalPtyId ||
    args.tabId !== consent.tabId ||
    args.leafId !== consent.leafId ||
    (args.leafId !== null &&
      state.terminalLayoutsByTabId[args.tabId]?.ptyIdsByLeafId?.[args.leafId] !== args.ptyId) ||
    codexDestinationAccountKey(notice) !== codexDestinationAccountKey(consent) ||
    resolveCodexBulkRuntimeLaneKey(args.ptyId, notice.laneKey) !== consent.runtimeLaneKey
  ) {
    return { allowed: false, focusOnRestart: false }
  }
  if (
    state.settings &&
    notice.laneKey &&
    isLocalCodexSelectionLaneKey(notice.laneKey) &&
    consent.nextAccountId !== undefined &&
    readSettingsActiveCodexAccountIdForLane(state.settings, notice.laneKey) !==
      consent.nextAccountId
  ) {
    return { allowed: false, focusOnRestart: false }
  }
  if (
    !consent.wasBusyOrUncertain &&
    args.leafId !== null &&
    classifyPaneLocalIdleState(state, 'codex', makePaneKey(args.tabId, args.leafId)) === 'busy'
  ) {
    return { allowed: false, focusOnRestart: false }
  }
  if (
    !consent.wasFresh &&
    (args.leafId === null ||
      resolveAgentAccountRestartResumeStartup('codex', {
        worktreeId: args.worktreeId,
        tabId: args.tabId,
        leafId: args.leafId,
        shellOverride: args.shellOverride,
        startupCwd: args.startupCwd
      }) === null)
  ) {
    return { allowed: false, focusOnRestart: false }
  }
  return { allowed: true, focusOnRestart: consent.focusOnRestart }
}

/** Verifies detached-pane Codex consent before claim; reopens prompt and returns false when stale. */
export function allowDetachedCodexPaneClaim(
  state: AppState,
  located: LocatedCodexPane,
  ptyId: string
): boolean {
  if (state.pendingPaneAccountRestarts[ptyId] !== 'codex') {
    return true
  }
  const { allowed } = verifyCodexBulkRestartConsentAtClaim(state, {
    ptyId,
    worktreeId: located.worktreeId,
    tabId: located.tab.id,
    leafId: located.leafId,
    startupCwd: located.tab.startupCwd ?? null,
    shellOverride: located.tab.shellOverride
  })
  if (!allowed) {
    state.reopenCodexRestartPrompt(ptyId)
  }
  return allowed
}
