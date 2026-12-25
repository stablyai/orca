import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'

/** Panes whose automatic recovery hit the cap, by the mounted xterm it applies to; a replacement starts without one. */
const manualRecoveryStore = createStore<{ instanceIdByPaneKey: Record<string, number> }>(() => ({
  instanceIdByPaneKey: {}
}))

export function offerManualRecovery(paneKey: string, instanceId: number): void {
  const { instanceIdByPaneKey } = manualRecoveryStore.getState()
  // Why: every key typed into a capped pane declines again, and each write notifies all mounted panes.
  if (instanceIdByPaneKey[paneKey] !== instanceId) {
    manualRecoveryStore.setState({
      instanceIdByPaneKey: { ...instanceIdByPaneKey, [paneKey]: instanceId }
    })
  }
}

export function withdrawManualRecovery(paneKey: string, instanceId: number): void {
  const { instanceIdByPaneKey } = manualRecoveryStore.getState()
  if (instanceIdByPaneKey[paneKey] === instanceId) {
    const { [paneKey]: _withdrawn, ...rest } = instanceIdByPaneKey
    manualRecoveryStore.setState({ instanceIdByPaneKey: rest })
  }
}

/** The recovery instance offered a manual Reconnect in this pane, if any. */
export function useManualRecoveryOffer(paneKey: string): number | undefined {
  return useStore(manualRecoveryStore, (state) => state.instanceIdByPaneKey[paneKey])
}
