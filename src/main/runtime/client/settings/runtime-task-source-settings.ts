import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { TASK_PROVIDERS } from '../../../../shared/work-items/task-providers'

export type RuntimeTaskSourceSettings = Pick<
  GlobalSettings,
  | 'defaultTaskSource'
  | 'defaultTaskViewPreset'
  | 'visibleTaskProviders'
  | 'jiraIntegrationVisible'
  | 'linearIntegrationVisible'
>

export function projectRuntimeTaskSourceSettings(
  settings: Partial<RuntimeTaskSourceSettings>
): RuntimeTaskSourceSettings {
  return {
    defaultTaskSource: settings.defaultTaskSource ?? 'github',
    defaultTaskViewPreset: settings.defaultTaskViewPreset ?? 'issues',
    visibleTaskProviders: settings.visibleTaskProviders ?? [...TASK_PROVIDERS],
    jiraIntegrationVisible: settings.jiraIntegrationVisible,
    linearIntegrationVisible: settings.linearIntegrationVisible
  }
}
