import type { Translate } from '@/i18n/use-translate'
import type { NewWorkspaceProjectOption } from '@/lib/workspace/creation/new-workspace-project-options'

export const NO_PROJECT_OPTION_ID = 'no-project'

/** The start page's row for a thread that belongs to no project. */
export function noProjectOption(t: Translate): NewWorkspaceProjectOption {
  return {
    kind: 'project',
    id: NO_PROJECT_OPTION_ID,
    projectId: NO_PROJECT_OPTION_ID,
    displayName: t('startPage.noProject', 'No project'),
    badgeColor: '',
    detail: t('startPage.noProjectHint', 'Not tied to a folder')
  }
}
