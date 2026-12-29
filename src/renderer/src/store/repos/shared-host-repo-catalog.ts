// What the repo catalog does when shares arrive or end: an ended share's host goes as a removed
// paired server's does (its held closes too), and the catalog is republished so every Projects,
// picker and settings reader (each keyed on `repos`) re-reads which hosts' projects are kept out.
import type { SharedBotHostsChanged } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { knownRuntimeHostIds } from '@/runtime/hosts/known-runtime-host-ids'
import {
  pairedTerminalTabCloseIntentStoreOf,
  reconcileWebSessionCloseReplaysWithCatalog
} from '@/runtime/web-session-tabs-sync/closing/web-session-close-replay'
import type { AppState } from '../types'

type RepoCatalogStore = {
  getState: () => Pick<
    AppState,
    | 'purgeStaleRuntimeHostState'
    | 'runtimeEnvironmentCatalogHydrated'
    | 'runtimeEnvironments'
    | 'pairedTerminalTabCloseIntentsByEnvironment'
    | 'clearPairedTerminalTabCloseIntents'
  > &
    Partial<Pick<AppState, 'recordPairedTerminalTabCloseIntent'>>
  setState: (update: (state: AppState) => Partial<AppState>) => void
}

export function followSharedHostsInRepoCatalog(store: RepoCatalogStore): SharedBotHostsChanged {
  return (endedEnvironmentIds) => {
    if (endedEnvironmentIds.length > 0) {
      store.getState().purgeStaleRuntimeHostState(endedEnvironmentIds)
    }
    const state = store.getState()
    reconcileWebSessionCloseReplaysWithCatalog(
      pairedTerminalTabCloseIntentStoreOf(store.getState),
      {
        listed: knownRuntimeHostIds(
          state.runtimeEnvironmentCatalogHydrated
            ? state.runtimeEnvironments.map((environment) => environment.id)
            : null
        ),
        retired: endedEnvironmentIds,
        sameHost: []
      }
    )
    store.setState((state) => ({ repos: [...state.repos] }))
  }
}
