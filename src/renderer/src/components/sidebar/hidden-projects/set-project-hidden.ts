import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { getIntlLocaleForCopy, translate } from '@/i18n/i18n'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import { userManagedRepos } from '../../../../../shared/project/catalog/hidden-projects'
import { revealHostInHostFilter } from '../worktree-list/controls/host-filter-reveal'
import { revealRepoInProjectFilter } from '@/lib/workspace/sidebar-visibility/project-filter-reveal'

type HiddenTarget = Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>

function currentRow(target: HiddenTarget): Repo | undefined {
  const hostId = getRepoExecutionHostId(target)
  return useAppStore
    .getState()
    .repos.find((repo) => repoMatchesHostIdentity(repo, target.id, hostId))
}

function hostNames(targets: readonly HiddenTarget[], copyKey: string): string {
  const state = useAppStore.getState()
  return new Intl.ListFormat(getIntlLocaleForCopy(copyKey), { type: 'conjunction' }).format(
    targets.map((target) => selectExecutionHostDisplayLabel(state, getRepoExecutionHostId(target)))
  )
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
  const missed = managed.filter((target) => !written.includes(target))
  if (hiddenAt === null) {
    if (missed.length > 0) {
      toast.error(
        translate('sidebar.hiddenProjects.showFailed', "Couldn't show {{name}} again.", { name })
      )
    }
    return missed.length === 0
  }
  const checkHost = translate(
    'sidebar.hiddenProjects.checkHost',
    'Check that it is connected and that its Orca is up to date.'
  )
  if (written.length === 0) {
    toast.error(
      translate('sidebar.hiddenProjects.hideFailedOnHost', "Couldn't hide {{name}} on {{host}}", {
        name,
        host: hostNames(missed, 'sidebar.hiddenProjects.hideFailedOnHost')
      }),
      { description: checkHost }
    )
    return false
  }
  const undo = {
    label: translate('sidebar.hiddenProjects.undo', 'Undo'),
    onClick: () => void undoHide(written, hiddenAt, name)
  }
  if (missed.length > 0) {
    toast.warning(
      translate(
        'sidebar.hiddenProjects.hiddenExceptOnHost',
        '{{name}} hidden, but not on {{host}}',
        {
          name,
          host: hostNames(missed, 'sidebar.hiddenProjects.hiddenExceptOnHost')
        }
      ),
      { description: checkHost, action: undo }
    )
    return false
  }
  toast.success(translate('sidebar.hiddenProjects.hidden', '{{name}} hidden', { name }), {
    description: translate(
      'sidebar.hiddenProjects.hiddenDescription',
      'Its terminals and agents keep running. Show it again at the bottom of the project list.'
    ),
    action: undo
  })
  return true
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
  revealHostInHostFilter(state, getRepoExecutionHostId(repo))
}
