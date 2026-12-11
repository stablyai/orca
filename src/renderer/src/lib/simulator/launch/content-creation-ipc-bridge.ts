export function registerContentCreationIpcBridge(
  unsubs: (() => void)[],
  isRuntimeEnvironmentActive: () => boolean
): void {
  const unsubscribeEmulatorAutoAttach = window.api.emulator?.onAutoAttach(
    ({ worktreeId, info, openTab }) => {
      if (isRuntimeEnvironmentActive()) {
        return
      }
      void import('./content-creation-ipc-handlers').then(({ handleEmulatorAutoAttach }) => {
        handleEmulatorAutoAttach(worktreeId, info, openTab)
      })
    }
  )
  if (unsubscribeEmulatorAutoAttach) {
    unsubs.push(unsubscribeEmulatorAutoAttach)
  }

  const unsubscribeEmulatorPaneFocus = window.api.emulator?.onPaneFocus(({ worktreeId }) => {
    if (isRuntimeEnvironmentActive()) {
      return
    }
    void import('./content-creation-ipc-handlers').then(({ handleEmulatorPaneFocus }) => {
      handleEmulatorPaneFocus(worktreeId)
    })
  })
  if (unsubscribeEmulatorPaneFocus) {
    unsubs.push(unsubscribeEmulatorPaneFocus)
  }
}
