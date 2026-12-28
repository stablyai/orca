import { appStoreActions } from '@/store/actions'
import { taskSourceRuntimeTarget } from '@/lib/work-items/task-source-runtime-target'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { LINEAR_INTEGRATION_SECTION_ID } from './task-provider-integration-section-ids'

/** Opens Linear's card for the host whose issues are shown. */
export function openLinearSettings(source: TaskSourceContext | null | undefined): void {
  appStoreActions.openSettingsTarget({
    pane: 'integrations',
    repoId: null,
    sectionId: LINEAR_INTEGRATION_SECTION_ID,
    ...(source ? { hostScope: taskSourceRuntimeTarget(source) } : {})
  })
  appStoreActions.openSettingsPage()
}
