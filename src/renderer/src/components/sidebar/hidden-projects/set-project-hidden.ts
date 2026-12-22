import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import {
  getRepoExecutionHostId,
  getRepoExecutionHostIdOrDefault,
  getSettingsFocusedExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { userManagedRepos } from '../../../../../shared/project/catalog/hidden-projects'
import { revealHostInHostFilter } from '../worktree-list/controls/host-filter-reveal'
import { revealRepoInProjectFilter } from '../worktree-list/controls/project-filter-reveal'

type HiddenTarget = Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>

function currentRow(target: HiddenTarget): Repo | undefined {
  const hostId = getRepoExecutionHostId(target)
  return useAppStore
    .getState()
    .repos.find((repo) => repoMatchesHostIdentity(repo, target.id, hostId))
}

async function writeHidden(
  targets: readonly HiddenTarget[],
  hiddenAt: number | null
): Promise<HiddenTarget[]> {
  const { updateRepo } = useAppStore.getState()
  const results = await Promise.all(
    targets.map((target) =>
      updateRepo(target.id, { hiddenAt }, { hostId: getRepoExecutionHostId(target) })
    )
  )
  return targets.filter((_, index) => results[index])
}

/** Undoes only this toast's hide: a copy shown since, or hidden again by a newer hide, is left alone. */
async function undoHide(
  targets: readonly HiddenTarget[],
  hiddenAt: number,
  name: string
): Promise<void> {
  const rows = targets.map(currentRow)
  // Removed meanwhile: nothing is left to show, which is not a failure.
  if (rows.every((row) => row === undefined)) {
    toast.info(
      translate('sidebar.hiddenProjects.undoGone', '{{name}} was removed from Orca.', { name })
    )
    return
  }
  const present = targets.filter((_, index) => rows[index]?.hiddenAt === hiddenAt)
  if ((await writeHidden(present, null)).length < present.length) {
    toast.error(
      translate('sidebar.hiddenProjects.showFailed', "Couldn't show {{name}} again.", { name })
    )
  }
}

/**
 * Hides or shows the given host copies of one project in the sidebar; terminals and agents keep
 * running. A header spanning hosts passes every copy it shows, so one action and one Undo cover all.
 */
export async function setProjectHidden(
  targets: readonly HiddenTarget[],
  hidden: boolean,
  name: string
): Promise<boolean> {
  // A shared agent's host's projects are its owner's: this window never hides or shows them there.
  const managed = userManagedRepos(targets)
  if (managed.length === 0) {
    return true
  }
  const hiddenAt = hidden ? Date.now() : null
  const written = await writeHidden(managed, hiddenAt)
  if (written.length < managed.length) {
    toast.error(
      hidden
        ? translate(
            'sidebar.hiddenProjects.hideFailed',
            "Couldn't hide {{name}}. Its host may need an Orca update.",
            { name }
          )
        : translate('sidebar.hiddenProjects.showFailed', "Couldn't show {{name}} again.", { name })
    )
  }
  if (hiddenAt !== null && written.length > 0) {
    toast.success(translate('sidebar.hiddenProjects.hidden', '{{name}} hidden', { name }), {
      description: translate(
        'sidebar.hiddenProjects.hiddenDescription',
        'Its terminals and agents keep running. Show it again from Hidden projects below the list.'
      ),
      action: {
        label: translate('sidebar.hiddenProjects.undo', 'Undo'),
        onClick: () => void undoHide(written, hiddenAt, name)
      }
    })
  }
  return written.length === managed.length
}

/**
 * Show in Hidden projects: also adds the project and its whole host to active filters excluding them.
 * The Settings toggle and Undo leave filters alone; other row filters can still hide the project.
 */
export async function showHiddenProjectInSidebar(repo: Repo): Promise<void> {
  if (!(await setProjectHidden([repo], false, repo.displayName))) {
    return
  }
  const state = useAppStore.getState()
  revealRepoInProjectFilter(state, repo.id)
  revealHostInHostFilter(
    state,
    getRepoExecutionHostIdOrDefault(repo, getSettingsFocusedExecutionHostId(state.settings))
  )
}
