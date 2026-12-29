import { toast } from 'sonner'
import type { Repo } from '#shared/repository/repo-types'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { translate } from '@/i18n/i18n'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'

/** Says so when the project's computer did not take a new name, icon or color. */
export async function reportUnsavedProjectIdentity(
  repo: Repo,
  saving: void | Promise<boolean>
): Promise<boolean> {
  const saved = (await saving) !== false
  if (!saved) {
    toast.error(
      translate(
        'settings.project.identity.saveFailed',
        "Couldn't save the change to {{name}} on {{host}}. Try again.",
        {
          name: repo.displayName,
          host: selectExecutionHostDisplayLabel(
            useAppStore.getState(),
            getRepoExecutionHostId(repo)
          )
        }
      ),
      // The name is saved on every keystroke.
      { id: 'project-identity-save-failed' }
    )
  }
  return saved
}
