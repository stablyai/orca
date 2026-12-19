import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getDefaultWorkspaceDir } from '../../../shared/orca-profiles/constants'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { getEffectiveHostSetting } from '../../../shared/execution-host/host-setting-overrides'
import { resolveHomeDirOverride } from '../../filesystem/home-path-expansion'

/** Where Create project suggests new projects on this host. An explicit projectsDir wins. Otherwise it ignores the seeded workspaceDir (treating it as user intent nests projects inside the worktree root) and repo-relative ones like .orca/worktrees, which name no folder until there is a repo. */
export function getDefaultCreateProjectParent(
  settings: Pick<GlobalSettings, 'hostSettingOverrides' | 'projectsDir'> & {
    workspaceDir?: string
  },
  home: string = homedir()
): string {
  const projectsDir = resolveHomeDirOverride(settings.projectsDir, home)
  if (projectsDir) {
    return projectsDir
  }
  const configured = getEffectiveHostSetting(
    settings,
    LOCAL_EXECUTION_HOST_ID,
    'defaultWorktreeLocation',
    settings.workspaceDir ?? ''
  ).trim()
  const isUntouchedDefault =
    normalizeRuntimePathForComparison(configured) ===
    normalizeRuntimePathForComparison(getDefaultWorkspaceDir(home))
  if (configured && isAbsolute(configured) && !isUntouchedDefault) {
    return configured
  }
  return defaultProjectsDirectory(home)
}

export function defaultProjectsDirectory(home: string): string {
  return join(home, 'orca', 'projects')
}
