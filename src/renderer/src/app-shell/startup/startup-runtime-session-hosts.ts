import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getRuntimeSshAccess } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { isRelayedThroughAny } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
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

/** No saved server names a paired machine's own WSL hosts, only their saved sessions do. */
async function listSavedRuntimeSessionHostsForStartup(): Promise<
  { hostId: ExecutionHostId; environmentId: string }[]
> {
  try {
    return ((await window.api.session?.listHostIds?.()) ?? []).flatMap((hostId) => {
      const parsed = parseExecutionHostId(hostId)
      return parsed?.kind === 'runtime' ? [{ hostId, environmentId: parsed.environmentId }] : []
    })
  } catch (err) {
    console.warn('Failed to list saved session hosts for startup:', err)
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
  const [environments, sharedEnvironmentIds, savedSessionHosts] = await Promise.all([
    listPairedRuntimeEnvironmentsForStartup(),
    listSharedWorkspaceHostEnvironmentIdsForStartup(),
    listSavedRuntimeSessionHostsForStartup()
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
  for (const { hostId, environmentId } of savedSessionHosts) {
    if (registeredEnvironmentIds && isRelayedThroughAny(environmentId, registeredEnvironmentIds)) {
      hostIds.add(hostId)
    }
  }
  return {
    hostIds: [...hostIds],
    sshHostIdByRuntimeHostId,
    ...(registeredEnvironmentIds ? { registeredEnvironmentIds } : {})
  }
}
