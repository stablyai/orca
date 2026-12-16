import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isWslHostRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { getProjectRuntimeSessionSummary } from '../settings/repository/runtime/repository-runtime-session-summary'

/** The distro's WSL host, whose clone flow is the WSL choice for a Windows-drive project. */
export function useWslHostIdForDistro(distro: string | null): ExecutionHostId | null {
  return useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) => {
    const wanted = distro?.toLowerCase()
    const host = wanted
      ? runtimeEnvironments.find(
          (environment) =>
            isWslHostRuntimeEnvironment(environment) &&
            environment.orcadDeployment.distro.toLowerCase() === wanted
        )
      : undefined
    return host ? toRuntimeExecutionHostId(host.id) : null
  })
}

/** Live terminals and active tasks across the project's repos, as the runtime setting counts them. */
export function useSessionCount(
  repoIds: readonly string[],
  field: 'liveTerminalCount' | 'activeTaskCount'
): number {
  return useAppStore((s) =>
    repoIds.reduce((sum, id) => sum + getProjectRuntimeSessionSummary(s, id)[field], 0)
  )
}
