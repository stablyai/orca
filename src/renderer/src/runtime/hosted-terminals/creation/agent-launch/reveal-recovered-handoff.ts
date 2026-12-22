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
import { webTerminalMirroredTabId } from '../../placement/web-session-terminal-placement'
import type { CreatedAgentTerminalIdentity } from '../terminal-create-contracts'
import { createdTerminalLeafId } from '../web-runtime-terminal-identity'

function navigationAt(worktreeId: string) {
  const state = useAppStore.getState()
  const tabId = resolveWebSessionVisibleTabId(state, worktreeId)
  return {
    workspace: state.activeWorktreeId,
    host: state.activeWorkspaceExecutionHostId,
    tabId,
    leafId: tabId ? state.terminalLayoutsByTabId[tabId]?.activeLeafId : undefined
  }
}

// Capture the user's selection at the click, before the host lookup can yield.
export function captureHandoffReveal(owner: WebSessionIntentOwner, worktreeId: string) {
  const initial = navigationAt(worktreeId)
  const host = toRuntimeExecutionHostId(owner.environmentId)
  return async (
    terminal: CreatedAgentTerminalIdentity,
    eligible: () => boolean
  ): Promise<boolean | 'navigation-cancelled'> => {
    if (!terminal.tabId || owner.pairingRevision === undefined) {
      return false
    }
    const tabId = webTerminalMirroredTabId(terminal.tabId)
    const leafId = createdTerminalLeafId(terminal)
    let moved = false
    const navigationCurrent = () => {
      const now = navigationAt(worktreeId)
      const sameWorkspace = now.workspace === initial.workspace && now.host === initial.host
      const atDestination = now.workspace === worktreeId && now.host === host
      const samePane = now.tabId === initial.tabId && now.leafId === initial.leafId
      const atTarget = now.tabId === tabId && (!leafId || now.leafId === leafId)
      moved ||= (!sameWorkspace && !atDestination) || (!samePane && !atTarget)
      return !moved
    }
    const current = () => navigationCurrent() && eligible()
    if (!current()) {
      return moved ? 'navigation-cancelled' : false
    }
    const revealed = await revealRecoveredHandoff(
      owner,
      worktreeId,
      tabId,
      leafId,
      current,
      initial.tabId
    ).catch(() => false)
    return !revealed && !navigationCurrent() ? 'navigation-cancelled' : revealed
  }
}

async function revealRecoveredHandoff(
  owner: WebSessionIntentOwner,
  worktreeId: string,
  tabId: string,
  leafId: string | undefined,
  current: () => boolean,
  initialTab: string | null
): Promise<boolean> {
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
    if (!current() || !isServerFrameDrawnWorkspace(owner.environmentId, worktreeId)) {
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
        webTerminalMirroredTabId(pending.hostTabId) === tabId
      ) {
        clearWebSessionFocusIntentIfMatches(owner, worktreeId, pending.hostTabId, leafId, current)
      }
    }
  }
  return (
    current() &&
    navigationAt(worktreeId).tabId === tabId &&
    activateAndRevealWorkspace(worktreeId, {
      executionHostId: toRuntimeExecutionHostId(owner.environmentId),
      providesInitialSurface: true
    }) !== false
  )
}
