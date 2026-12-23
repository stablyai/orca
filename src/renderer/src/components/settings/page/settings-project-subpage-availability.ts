import type { Repo } from '../../../../../shared/repository/repo-types'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import {
  getSettingsProjectHostRepo,
  type SettingsProject
} from '../navigation/settings-project-list'
import type { ProjectSettingsSubpage } from '../repository/project/ProjectSettingsHub'
import { showsProjectRuntimeSetting } from '../repository/runtime/project-runtime-setting-visibility'

/** Whether an open Hosts & runtime subpage no longer exists on the active project's selected checkout. */
export function isHostsSubPageUnavailable(args: {
  projectSubPage: ProjectSettingsSubpage | null
  activeSectionId: string
  pendingSectionId: string | null
  activeProject: SettingsProject | undefined
  activeCheckout: ProjectHostSetup | undefined
  repos: readonly Repo[]
}): boolean {
  if (
    args.projectSubPage !== 'hosts' ||
    !args.activeProject ||
    !args.activeCheckout ||
    // A jump to another project sets that project's subpage before it becomes the active section.
    (args.pendingSectionId !== null && args.pendingSectionId !== args.activeSectionId)
  ) {
    return false
  }
  const repo = getSettingsProjectHostRepo(
    args.activeProject,
    args.repos,
    args.activeCheckout.hostId,
    args.activeCheckout.id
  )
  // The hub and search only open this page on a Windows host, so the checkout alone decides here.
  return repo !== undefined && !showsProjectRuntimeSetting(repo, true)
}
