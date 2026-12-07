import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { TaskProvider } from '../../../../shared/work-items/task-providers'

// Shows Jira and It's a Plan once for profiles saved before each existed; a later hide sticks.
export function migrateVisibleTaskProviders(
  providers: readonly TaskProvider[],
  settings: Partial<GlobalSettings> | undefined
): { providers: TaskProvider[]; needsSave: boolean } {
  let next = [...providers]
  let needsSave = false
  for (const [provider, defaulted] of [
    ['jira', settings?.visibleTaskProvidersDefaultedForJira === true],
    ['itsaplan', settings?.visibleTaskProvidersDefaultedForItsaplan === true]
  ] as const) {
    if (defaulted) {
      continue
    }
    needsSave = true
    if (!next.includes(provider)) {
      next = [...next, provider]
    }
  }
  return { providers: next, needsSave }
}
