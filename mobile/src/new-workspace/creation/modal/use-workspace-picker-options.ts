import { getProjectIdentityKey } from '../../../../../src/shared/project/host-setup/project-host-setup-projection'
import {
  deriveRepoSlug,
  type PasteRepoCandidate
} from '../../source-selection/smart-source-paste-intent'
import {
  buildNewWorkspaceProjectOptions,
  buildNewWorkspaceRunTargetOptions,
  getNewWorkspaceRunTarget
} from '../../source-selection/presentation/new-workspace-project-targets'
import { useMemo } from 'react'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { serverOf, type resolveFormHost } from './new-workspace-form-host'
import type { MobileWorkspaceRepo, NewWorktreeModalProps } from '../forms/new-worktree-modal-types'

export function useWorkspacePickerOptions(
  repos: MobileWorkspaceRepo[],
  selectedRepo: MobileWorkspaceRepo | null,
  repoServer: ReturnType<typeof resolveFormHost>['repoServer'],
  hostPlatform: Parameters<typeof getNewWorkspaceRunTarget>[2],
  hostLabelById: NewWorktreeModalProps['hostLabelById']
) {
  const t = useMobileTranslation()
  // Why one client's: a source's repo switch is looked up through the picked repo's client.
  const hostRepos = useMemo(
    () => repos.filter((repo) => serverOf(repo) === repoServer),
    [repoServer, repos]
  )
  const pasteRepos = useMemo<PasteRepoCandidate[]>(
    () =>
      hostRepos.map((repo) => ({
        id: repo.id,
        displayName: repo.displayName,
        slug: deriveRepoSlug(repo)
      })),
    [hostRepos]
  )
  const projectPickerItems = useMemo(() => buildNewWorkspaceProjectOptions(repos), [repos])
  const selectedProjectId = selectedRepo ? getProjectIdentityKey(selectedRepo) : null
  const selectedProject =
    projectPickerItems.find((project) => project.id === selectedProjectId) ?? null
  const runTargetPickerItems = useMemo(
    () =>
      buildNewWorkspaceRunTargetOptions(repos, selectedProjectId, t, hostPlatform, hostLabelById),
    [hostLabelById, hostPlatform, repos, selectedProjectId, t]
  )
  const selectedRunTarget = selectedRepo
    ? getNewWorkspaceRunTarget(selectedRepo, t, hostPlatform, hostLabelById)
    : null
  return {
    hostRepos,
    pasteRepos,
    projectPickerItems,
    selectedProjectId,
    selectedProject,
    runTargetPickerItems,
    selectedRunTarget
  }
}
