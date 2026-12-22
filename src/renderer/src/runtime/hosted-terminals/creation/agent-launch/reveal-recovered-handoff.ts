import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { activateWebRuntimeSessionTab } from '../../../web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import type { WebSessionIntentOwner } from '../../../web-session-tabs-sync/identity/web-session-intent-owner'
import { useAppStore } from '@/store/index'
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
  const activated = await activateWebRuntimeSessionTab({
    isCurrent: current,
    worktreeId,
    tabId,
    leafId,
    environmentId: owner.environmentId,
    expectedPairingRevision: owner.pairingRevision,
    expectedCurrentLocalTabId: visibleTab()
  })
  if (!activated) {
    return false
  }
  // Caller-only activation need not publish a new snapshot. Retire only our own focus request.
  if (!isServerFrameDrawnWorkspace(owner.environmentId, worktreeId)) {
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
      if (visibleTab() !== tabId) {
        return false
      }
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
    activateAndRevealWorkspace(worktreeId, {
      executionHostId: toRuntimeExecutionHostId(owner.environmentId),
      providesInitialSurface: true
    }) !== false
  )
}
