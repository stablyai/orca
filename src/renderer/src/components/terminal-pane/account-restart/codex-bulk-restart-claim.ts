import { resolveRuntimeSelection } from '#shared/agent-accounts/runtime-selection'
import {
  codexDestinationAccountKey,
  resolveCodexBulkRuntimeLaneKey
} from '@/components/status-bar/accounts/codex-restart-status-summary'
import { resolveAgentAccountRestartResumeStartup } from '@/lib/agent-session/accounts/agent-account-restart-startup'
import { isLocalCodexSelectionLaneKey } from '@/lib/agent-session/accounts/codex-pane-selection-lane'
import { classifyPaneLocalIdleState } from '@/lib/provider-accounts/account-switch-smart-sessions'
import { callOffRestartTypedIn } from '@/lib/provider-accounts/restart-typing-hold'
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
    const selection = settings.activeCodexManagedAccountIdsByRuntime
    if (!selection) {
      return null
    }
    const result = resolveRuntimeSelection(selection, {
      runtime: 'wsl',
      wslDistro: selectionLaneKey.slice(4)
    })
    return result.kind === 'selected' ? result.accountId : null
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

/** Last check before a detached restart is claimed: false reopens a stale Codex prompt, or keeps a
 *  Claude terminal someone has typed in. */
export function allowDetachedCodexPaneClaim(
  state: AppState,
  located: LocatedCodexPane,
  ptyId: string
): boolean {
  const { worktreeId, tab, leafId } = located
  if (state.pendingPaneAccountRestarts[ptyId] !== 'codex') {
    return !leafId || !callOffRestartTypedIn(ptyId, { worktreeId, tabId: tab.id, leafId })
  }
  const { allowed } = verifyCodexBulkRestartConsentAtClaim(state, {
    ptyId,
    worktreeId,
    tabId: tab.id,
    leafId,
    startupCwd: tab.startupCwd ?? null,
    shellOverride: tab.shellOverride
  })
  if (!allowed) {
    state.reopenCodexRestartPrompt(ptyId)
  }
  return allowed
}
