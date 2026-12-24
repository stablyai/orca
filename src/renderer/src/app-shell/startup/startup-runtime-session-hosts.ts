import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getRuntimeSshAccess } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { isPairedWebClientWindow } from '../chrome/desktop-window-chrome'

async function listPairedRuntimeEnvironmentsForStartup() {
  try {
    return await window.api.runtimeEnvironments.list()
  } catch (err) {
    console.warn('Failed to list runtime session hosts for startup:', err)
    return null
  }
}

async function listSharedWorkspaceHostEnvironmentIdsForStartup(): Promise<string[]> {
  if (isPairedWebClientWindow() || !window.api.sharedBotHosts?.list) {
    return []
  }
  try {
    const state = await window.api.sharedBotHosts.list()
    return state.sharing === true ? state.hosts.map((host) => host.environmentId) : []
  } catch (err) {
    console.warn('Failed to list shared workspace session hosts for startup:', err)
    return []
  }
}

export async function listRuntimeSessionHostsForStartup(): Promise<{
  hostIds: ExecutionHostId[]
  sshHostIdByRuntimeHostId: Map<ExecutionHostId, ExecutionHostId>
  registeredEnvironmentIds?: ReadonlySet<string>
}> {
  const sshHostIdByRuntimeHostId = new Map<ExecutionHostId, ExecutionHostId>()
  const hostIds = new Set<ExecutionHostId>()
  const [environments, sharedEnvironmentIds] = await Promise.all([
    listPairedRuntimeEnvironmentsForStartup(),
    listSharedWorkspaceHostEnvironmentIdsForStartup()
  ])
  const registeredEnvironmentIds = environments
    ? new Set(environments.map((environment) => environment.id))
    : undefined
  for (const environment of environments ?? []) {
    const hostId = toRuntimeExecutionHostId(environment.id)
    const sshTargetId = getRuntimeSshAccess(environment)?.sshTargetId
    if (sshTargetId) {
      sshHostIdByRuntimeHostId.set(hostId, toSshExecutionHostId(sshTargetId))
    }
    hostIds.add(hostId)
  }
  for (const environmentId of sharedEnvironmentIds) {
    hostIds.add(toRuntimeExecutionHostId(environmentId))
  }
  return {
    hostIds: [...hostIds],
    sshHostIdByRuntimeHostId,
    ...(registeredEnvironmentIds ? { registeredEnvironmentIds } : {})
  }
}
