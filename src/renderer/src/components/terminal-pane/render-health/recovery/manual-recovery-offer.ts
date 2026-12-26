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

const startRetryKey = (tabId: string): string => `start-retry:${tabId}`

/** Automatic recovery gave up on a tab whose start timed out in WSL: only a Retry click starts it. */
export const offerStartRetry = (tabId: string): void => offerManualRecovery(startRetryKey(tabId), 0)

export const withdrawStartRetry = (tabId: string): void =>
  withdrawManualRecovery(startRetryKey(tabId), 0)

/** Never beside a Reconnect offer in the tab: that is recovery's own way on. */
export function isStartRetryOffered(
  tabId: string,
  state = manualRecoveryStore.getState()
): boolean {
  const offers = state.instanceIdByPaneKey
  return (
    startRetryKey(tabId) in offers &&
    !Object.keys(offers).some((key) => key.startsWith(`${tabId}:`))
  )
}

export function useStartRetryOffered(tabId: string): boolean {
  return useStore(manualRecoveryStore, (state) => isStartRetryOffered(tabId, state))
}
