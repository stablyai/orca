import { syncCustomAcpAgentLabels } from '#shared/agent-status/presentation/custom-agent-label-registry'
import { syncCustomCliProcessConfigs } from '#shared/agent-status/process/custom-cli-process-registry'
import type { StoreObserverHost } from '../../store-observer-installers'

export function installCustomAgentRegistryObserver(store: StoreObserverHost): void {
  const sync = (settings: ReturnType<StoreObserverHost['getState']>['settings']): void => {
    syncCustomAcpAgentLabels(settings?.customAcpAgents)
    syncCustomCliProcessConfigs(settings?.customCliAgents)
  }
  sync(store.getState().settings)
  store.subscribe((state, previous) => {
    if (
      state.settings?.customAcpAgents !== previous.settings?.customAcpAgents ||
      state.settings?.customCliAgents !== previous.settings?.customCliAgents
    ) {
      sync(state.settings)
    }
  })
}
