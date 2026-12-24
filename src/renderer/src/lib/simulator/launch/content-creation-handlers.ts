import { ensureSimulatorTab } from '@/lib/simulator/tabs/ensure-simulator-tab'
import {
  isManualSimulatorLaunchPending,
  rememberPrelaunchedSimulatorSession
} from '@/lib/simulator/launch/simulator-launch-coordination'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { EMULATOR_SESSION_ENDED_EVENT } from '@/components/emulator-pane/session/use-emulator-pane-session-events'
import type { EmulatorEvent } from './content-creation-ipc-bridge'

export function applyEmulatorAutoAttach({
  worktreeId,
  info,
  openTab,
  split
}: EmulatorEvent<'onAutoAttach'>): void {
  const publish = (): void => {
    window.dispatchEvent(
      new CustomEvent('orca:emulator-auto-attach', { detail: { worktreeId, info } })
    )
  }
  if (openTab === false) {
    // Another person's attach: a pane already showing the simulator follows it; no tab opens.
    publish()
    return
  }
  if (isManualSimulatorLaunchPending(worktreeId)) {
    // Why: manual launches pre-attach so the ready pane opens in the right split, not as a hidden tab in this group.
    rememberPrelaunchedSimulatorSession(worktreeId, info)
    return
  }
  // Main started it for the CLI or an agent; this window did not open it.
  ensureSimulatorTab(worktreeId, {
    surfacePane: false,
    ...(split
      ? {
          split: split.direction,
          ...(split.besideGroupId ? { targetGroupId: split.besideGroupId } : {})
        }
      : {}),
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    tabFolder: null
  })
  // A watcher can find an already-mounted simulator; publish stream info without reattaching it.
  window.setTimeout(publish, 0)
}

export function applyEmulatorPaneFocus({ worktreeId }: EmulatorEvent<'onPaneFocus'>): void {
  ensureSimulatorTab(worktreeId, {
    surfacePane: true,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    tabFolder: null
  })
}

export function publishEmulatorSessionEnded(detail: EmulatorEvent<'onSessionEnded'>): void {
  window.dispatchEvent(new CustomEvent(EMULATOR_SESSION_ENDED_EVENT, { detail }))
}
