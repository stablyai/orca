import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId
} from '../../../../shared/execution-host/execution-host'
import { getHostSettingOverride } from '../../../../shared/execution-host/host-setting-overrides'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { computeRemoteWorktreePath } from '../../../ipc/worktrees/paths/worktree-logic'
import {
  retirementHostIdentity,
  retirementNamespaceKey,
  retirementNamespaceKeysToRead,
  type SshTargetLookup
} from './worktree-retirement-namespace'

export const RETIREMENT_PROBE_NAME = 'orca-retirement-probe'

export type RetirementPathSettings = Pick<
  GlobalSettings,
  'nestWorkspaces' | 'workspaceDir' | 'hostSettingOverrides'
> & {
  wslMirrorDistro?: string
}

/** Where a host that did not receive this client's per-host directory places the same project. */
export function withoutHostWorkspaceDirectory(
  settings: RetirementPathSettings
): RetirementPathSettings {
  return { ...settings, hostSettingOverrides: undefined }
}

/** Read the pre-host-directory sibling namespace during upgrade; new writes use only the canonical path. */
export function getRemoteRetirementNamespaceKeysToRead(
  repo: Repo,
  namespaceKey: string,
  settings: RetirementPathSettings,
  lookupSshTarget?: SshTargetLookup
): string[] {
  const keys = retirementNamespaceKeysToRead(repo, namespaceKey, lookupSshTarget)
  if (
    !getRepoRoutingConnectionId(repo) ||
    repo.worktreeBasePath?.trim() ||
    getHostSettingOverride(settings, getRepoExecutionHostId(repo), 'defaultWorktreeLocation') ===
      undefined
  ) {
    return keys
  }

  // Before host Workspace Directory support, remote probes used the client default and fell back
  // to a sibling of the repo. Retain those tombstones while reading the new host-scoped namespace.
  const previousProbePath = computeRemoteWorktreePath(RETIREMENT_PROBE_NAME, repo.path, settings, {
    useConfiguredAbsolutePath: false
  })
  const previousNamespaceKey = retirementNamespaceKey(
    retirementHostIdentity(repo, lookupSshTarget),
    previousProbePath
  )
  for (const key of retirementNamespaceKeysToRead(repo, previousNamespaceKey, lookupSshTarget)) {
    if (!keys.includes(key)) {
      keys.push(key)
    }
  }
  return keys
}
