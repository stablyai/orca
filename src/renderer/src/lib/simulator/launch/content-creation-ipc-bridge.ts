import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'

export function registerContentCreationIpcBridge(
  unsubs: (() => void)[],
  isRuntimeEnvironmentActive: () => boolean
): void {
  const unsubscribeEmulatorAutoAttach = window.api.emulator?.onAutoAttach(
    ({ worktreeId, info, openTab }) => {
      if (isRuntimeEnvironmentActive()) {
        return
      }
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
      void Promise.all([
        import('@/lib/simulator/tabs/ensure-simulator-tab'),
        import('@/lib/simulator/launch/simulator-launch-coordination')
      ]).then(
        ([
          { ensureSimulatorTab },
          { isManualSimulatorLaunchPending, rememberPrelaunchedSimulatorSession }
        ]) => {
          if (isManualSimulatorLaunchPending(worktreeId)) {
            // Why: manual launches pre-attach so the ready pane opens in the right split, not as a hidden tab in this group.
            rememberPrelaunchedSimulatorSession(worktreeId, info)
            return
          }
          ensureSimulatorTab(worktreeId, {
            surfacePane: false,
            executionHostId: LOCAL_EXECUTION_HOST_ID
          })
          // A watcher can find an already-mounted simulator; publish stream info without reattaching it.
          window.setTimeout(publish, 0)
        }
      )
    }
  )
  if (unsubscribeEmulatorAutoAttach) {
    unsubs.push(unsubscribeEmulatorAutoAttach)
  }

  const unsubscribeEmulatorPaneFocus = window.api.emulator?.onPaneFocus(({ worktreeId }) => {
    if (isRuntimeEnvironmentActive()) {
      return
    }
    void import('@/lib/simulator/tabs/ensure-simulator-tab').then(({ ensureSimulatorTab }) => {
      ensureSimulatorTab(worktreeId, {
        surfacePane: true,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      })
    })
  })
  if (unsubscribeEmulatorPaneFocus) {
    unsubs.push(unsubscribeEmulatorPaneFocus)
  }
}
