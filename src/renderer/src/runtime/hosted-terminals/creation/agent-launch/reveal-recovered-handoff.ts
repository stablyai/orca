import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { activateWebRuntimeSessionTab } from '../../../web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import type { WebSessionIntentOwner } from '../../../web-session-tabs-sync/identity/web-session-intent-owner'
import { useAppStore } from '@/store/index'
import { buildFrameDrawnTabSelectionPatch } from '@/store/slices/tabs/frame-drawn-follow-selection'
import { waitForMirroredTerminalTab } from '../../placement/web-runtime-terminal-placement-settlement'
import { refreshWebRuntimeSessionTabsSnapshot } from '../../../web-session-tabs-sync/inventory/web-runtime-session-snapshot'
import { isServerFrameDrawnWorkspace } from '../../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  clearWebSessionFocusIntentIfMatches,
  peekWebSessionFocusIntent,
  resolveWebSessionVisibleTabId
} from '../../../web-session-tabs-sync/navigation/web-session-focus-intent'
import {
  webTerminalMirroredTabId,
  webTerminalPlacementParentTabId
} from '../../placement/web-session-terminal-placement'
import type { CreatedAgentTerminalIdentity } from '../terminal-create-contracts'
import { createdTerminalLeafId } from '../web-runtime-terminal-identity'

export async function revealRecoveredHandoff(
  owner: WebSessionIntentOwner,
  worktreeId: string,
  terminal: CreatedAgentTerminalIdentity,
  current: () => boolean
): Promise<boolean> {
  if (!terminal.tabId || owner.pairingRevision === undefined || !current()) {
    return false
  }
  const tabId = webTerminalMirroredTabId(terminal.tabId)
  const leafId = createdTerminalLeafId(terminal)
  const visibleTab = () => resolveWebSessionVisibleTabId(useAppStore.getState(), worktreeId)
  const initialTab = visibleTab()
  const initialWorkspace = useAppStore.getState().activeWorktreeId
  const activated = await activateWebRuntimeSessionTab({
    isCurrent: current,
    worktreeId,
    tabId,
    leafId,
    environmentId: owner.environmentId,
    expectedPairingRevision: owner.pairingRevision,
    expectedCurrentLocalTabId: initialTab
  })
  if (!activated) {
    return false
  }
  if (isServerFrameDrawnWorkspace(owner.environmentId, worktreeId)) {
    // Activation can finish before the layout frame draws the tab. Respect intervening navigation.
    if (!current() || !(await waitForMirroredTerminalTab(worktreeId, tabId))) {
      return false
    }
    const selected = visibleTab()
    const workspace = useAppStore.getState().activeWorktreeId
    if (
      !current() ||
      !isServerFrameDrawnWorkspace(owner.environmentId, worktreeId) ||
      (workspace !== initialWorkspace && workspace !== worktreeId) ||
      (selected !== initialTab && selected !== tabId)
    ) {
      return false
    }
    const state = useAppStore.getState()
    const tab = state.unifiedTabsByWorktree[worktreeId]?.find((candidate) => candidate.id === tabId)
    if (tab?.contentType !== 'terminal') {
      return false
    }
    useAppStore.setState(buildFrameDrawnTabSelectionPatch(state, worktreeId, tab, leafId))
  } else {
    // Caller-only activation need not publish a new snapshot. Retire only our own focus request.
    const pending = peekWebSessionFocusIntent(owner, worktreeId)
    try {
      if (!current()) {
        return false
      }
      await refreshWebRuntimeSessionTabsSnapshot(owner.environmentId, worktreeId, {
        expectedEnvironmentPairingRevision: owner.pairingRevision,
        afterCurrentInFlight: true,
        acceptCurrentSnapshot: true,
        isCurrent: current,
        errorMode: 'throw'
      })
    } finally {
      if (
        pending &&
        pending === peekWebSessionFocusIntent(owner, worktreeId) &&
        webTerminalPlacementParentTabId(pending.hostTabId) ===
          webTerminalPlacementParentTabId(terminal.tabId)
      ) {
        clearWebSessionFocusIntentIfMatches(owner, worktreeId, pending.hostTabId, leafId, current)
      }
    }
  }
  return (
    current() &&
    visibleTab() === tabId &&
    activateAndRevealWorkspace(worktreeId, {
      executionHostId: toRuntimeExecutionHostId(owner.environmentId),
      providesInitialSurface: true
    }) !== false
  )
}
