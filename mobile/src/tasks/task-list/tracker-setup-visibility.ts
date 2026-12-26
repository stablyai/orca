import type { TaskIntegrationVisibility } from '../../../../src/shared/work-items/task-providers'
import type { ClientSettingsActionsModel } from '../screen-state/use-mobile-tasks-client-settings-actions'

type TrackerSetup = Pick<
  ClientSettingsActionsModel,
  | 'linearAccountBindingRef'
  | 'jiraAccountBindingRef'
  | 'setShowLinearConnect'
  | 'setLinearApiKeyDraft'
  | 'setLinearConnectState'
  | 'setLinearConnectError'
  | 'setShowJiraConnect'
>

/** Invalidate pending account writes before dismissing setup or discarding a draft. */
export function closeHiddenTrackerSetup(
  settings: TaskIntegrationVisibility,
  setup: TrackerSetup
): void {
  if (settings.linearIntegrationVisible === false) {
    setup.linearAccountBindingRef.current = null
    setup.setShowLinearConnect(false)
    setup.setLinearApiKeyDraft('')
    setup.setLinearConnectState('idle')
    setup.setLinearConnectError('')
  }
  if (settings.jiraIntegrationVisible === false) {
    setup.jiraAccountBindingRef.current = null
    setup.setShowJiraConnect(false)
  }
}
