import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  normalizeTaskProviderSettings,
  type TaskProvider
} from '../../../../shared/work-items/task-providers'

export function migrateTaskProviderDefaults(
  settings: Partial<GlobalSettings> | undefined,
  markNeedsSave: () => void
): Pick<GlobalSettings, 'defaultTaskSource' | 'visibleTaskProviders'> {
  const raw = normalizeTaskProviderSettings({
    visibleTaskProviders: settings?.visibleTaskProviders,
    defaultTaskSource: settings?.defaultTaskSource
  })
  const defaultedForJira = settings?.visibleTaskProvidersDefaultedForJira === true
  const defaultedForNotion = settings?.visibleTaskProvidersDefaultedForNotion === true
  // One-time: surface newly added providers without re-showing ones the user later hides.
  const newProviders: TaskProvider[] = [
    ...(defaultedForJira ? [] : ['jira' as const]),
    ...(defaultedForNotion ? [] : ['notion' as const])
  ]
  if (newProviders.length > 0) {
    markNeedsSave()
  }
  return normalizeTaskProviderSettings({
    visibleTaskProviders: [...new Set([...raw.visibleTaskProviders, ...newProviders])],
    defaultTaskSource: raw.defaultTaskSource
  })
}
