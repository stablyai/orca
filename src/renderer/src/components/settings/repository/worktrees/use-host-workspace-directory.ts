import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { Repo } from '#shared/repository/repo-types'
import { getRepoExecutionHostId, parseExecutionHostId } from '#shared/execution-host/execution-host'
import { isRuntimePathAbsoluteForRepo } from '#shared/worktree/paths/configured-worktree-base-path'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { useHostSetting } from '../../host-scope/use-host-setting'

/** The workspace folder of the computer the project is on; empty while that is not known. */
export function useHostWorkspaceDirectory(
  repo: Repo,
  localSettings: Pick<GlobalSettings, 'workspaceDir'> | null
): string {
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  const { setting } = useHostSetting({
    owner: runtimeTargetForOwnerEnvironment(host?.kind === 'runtime' ? host.environmentId : null),
    settingKey: 'workspaceDir',
    localSettings: localSettings ?? {},
    updateLocalSettings: () => {},
    updateFailedMessage: ''
  })
  const directory = setting.state === 'ready' ? setting.value : ''
  // Over SSH, worktrees never go to an absolute folder of this computer.
  return host?.kind === 'ssh' && isRuntimePathAbsoluteForRepo(repo.path, directory) ? '' : directory
}
