import { appStoreActions } from '@/store/actions'
import { LINEAR_INTEGRATION_SECTION_ID } from './task-provider-integration-section-ids'

export function openLinearSettings(): void {
  appStoreActions.openSettingsTarget({
    pane: 'integrations',
    repoId: null,
    sectionId: LINEAR_INTEGRATION_SECTION_ID
  })
  appStoreActions.openSettingsPage()
}
