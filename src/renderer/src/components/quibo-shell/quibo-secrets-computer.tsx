import type React from 'react'
import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { AppStateViewContext, type AppStateView } from '@/store/retained-views/app-state-view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { ProjectHostSetup } from '../../../../shared/project/project-types'

const unsubscribed = (): void => {}

/**
 * Orca's secrets section starts on the first computer it reads. This read-only view lists `hostId`
 * first for the section inside; the store and its order stay as they are.
 */
export function QuiboSecretsComputer({
  hostId,
  setups,
  children
}: {
  hostId: ExecutionHostId
  setups: readonly ProjectHostSetup[]
  children: React.ReactNode
}): React.JSX.Element {
  // A view does not subscribe, so a renamed or removed computer needs a new one.
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const view = useMemo<AppStateView>(() => {
    const projectHostSetups = [
      ...setups.filter((setup) => setup.hostId === hostId),
      ...setups.filter((setup) => setup.hostId !== hostId)
    ]
    const getState: AppStateView['getState'] = () => ({
      ...useAppStore.getState(),
      projectHostSetups,
      runtimeEnvironments
    })
    return { getState, getInitialState: getState, subscribe: () => unsubscribed }
  }, [hostId, setups, runtimeEnvironments])
  return <AppStateViewContext.Provider value={view}>{children}</AppStateViewContext.Provider>
}
