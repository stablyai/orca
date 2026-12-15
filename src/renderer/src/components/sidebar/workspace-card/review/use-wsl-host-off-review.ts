import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { isWslHostOffForForge } from '@/store/github/repositories/wsl-host-off-forge'

/** E9: the repo's WSL host is off, so its review badges show the last known status. */
export function useWslHostOffForRepo(
  repo: Pick<Repo, 'executionHostId' | 'connectionId'> | undefined
): boolean {
  const host = repo ? parseExecutionHostId(getRepoExecutionHostId(repo)) : null
  const environmentId = host?.kind === 'runtime' ? host.environmentId : ''
  return useAppStoreFieldsWhen(
    environmentId !== '',
    ['runtimeEnvironments', 'wslHostStatuses'],
    ({ runtimeEnvironments, wslHostStatuses }) =>
      isWslHostOffForForge({ runtimeEnvironments, wslHostStatuses }, environmentId),
    false
  )
}
