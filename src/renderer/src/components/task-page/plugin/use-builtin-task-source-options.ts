import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  normalizeVisibleTaskProviders,
  restoreAvailableDefaultTaskProvider
} from '../../../../../shared/work-items/task-providers'
import { getSourceOptions } from '../task-page-localized-options'

/** Built-in source tabs for the plugin page, filtered the same way the built-in page filters them. */
export function useVisibleBuiltinTaskSourceOptions(): ReturnType<typeof getSourceOptions> {
  const visibleTaskProviders = useAppStoreKey(
    'settings',
    (settings) => settings?.visibleTaskProviders
  )
  const defaultTaskSource = useAppStoreKey('settings', (settings) => settings?.defaultTaskSource)
  const gitlabInstalled = useAppStoreKey(
    'preflightStatus',
    (status) => status?.glab?.installed === true
  )
  const linearConnected = useAppStoreKey('linearStatus', (status) => status?.connected === true)
  return useMemo(() => {
    const visible = restoreAvailableDefaultTaskProvider(
      normalizeVisibleTaskProviders(visibleTaskProviders),
      { gitlabInstalled, linearConnected },
      defaultTaskSource
    )
    return getSourceOptions().filter((option) => visible.includes(option.id))
  }, [defaultTaskSource, gitlabInstalled, linearConnected, visibleTaskProviders])
}
