import { englishTranslate } from '#shared/i18n/english-translate'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import { getWslHomeAsync } from '../../wsl/discovery/distro-catalog'
import { computeWorkspaceRootAsync, hasRepoWorktreeBasePath } from '../paths/worktree-logic'
import type { WorktreePathSettings } from '../paths/worktree-path-settings'

/** The workspace root of a create, which must not end up on a Windows drive because a WSL home could not be read. */
export function resolveCreateWorkspaceRoot(
  repo: Pick<Repo, 'path' | 'worktreeBasePath' | 'kind'>,
  pathSettings: WorktreePathSettings
): Promise<string> {
  return computeWorkspaceRootAsync(repo.path, pathSettings, async (distro) => {
    const home = await getWslHomeAsync(distro)
    // The project's own location is the way out of this refusal.
    if (!home && !hasRepoWorktreeBasePath(repo)) {
      const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
      throw new Error(
        // Settings offer folder projects no Worktree location.
        isFolderRepo(repo)
          ? translate(
              'newWorkspace.wslHomeUnreadableRetry',
              'Could not read the home folder of WSL distro {{distro}}, where new worktrees of this project go. Try again.',
              { distro }
            )
          : translate(
              'newWorkspace.wslHomeUnreadable',
              'Could not read the home folder of WSL distro {{distro}}, where new worktrees of this project go. Try again, or set “Worktree location” in the project’s settings to a relative path such as ../worktrees.',
              { distro }
            )
      )
    }
    return home
  })
}
