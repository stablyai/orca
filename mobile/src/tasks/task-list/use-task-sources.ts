import { useMemo } from 'react'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import type { ProviderLoadActionsModel } from './use-mobile-tasks-provider-load-actions'

/** The sources the computer has connected, and those of them turned on in the filter sheet. */
export function useTaskSources({
  hiddenSources,
  jiraConnection,
  linearConnected,
  visibleProviders
}: Pick<
  ProviderLoadActionsModel,
  'hiddenSources' | 'jiraConnection' | 'linearConnected' | 'visibleProviders'
>) {
  const connectedSources = useMemo(
    () =>
      visibleProviders.filter(
        (provider) =>
          (provider !== 'linear' || linearConnected) &&
          (provider !== 'jira' || jiraConnection.connected) &&
          // Local patch (item 188): Matter is desktop-only in stage 1; phones wait for S4.
          provider !== 'matter'
      ),
    [jiraConnection.connected, linearConnected, visibleProviders]
  )
  const shownSources = useMemo((): readonly TaskProvider[] => {
    const shown = connectedSources.filter((provider) => !hiddenSources?.includes(provider))
    // A source turned off here and later the only one connected still shows.
    return shown.length > 0 ? shown : connectedSources
  }, [connectedSources, hiddenSources])
  return { connectedSources, shownSources }
}
