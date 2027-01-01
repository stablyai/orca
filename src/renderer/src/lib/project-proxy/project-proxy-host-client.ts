import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectProxySettings } from '#shared/network/project-proxy'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getProjectSetupRuntimeTarget } from '@/store/projects/project-host-routing'

export function isProjectProxyMethodUnsupportedError(error: unknown): boolean {
  return isMethodMissing(error, HOSTS_BEFORE.v1_4_330)
}

type ProjectProxyWriteSettings = {
  httpProxyUrl?: string
  httpProxyBypassRules?: string
}

function resolveTarget(hostId?: ExecutionHostId) {
  return hostId ? getProjectSetupRuntimeTarget(hostId) : ({ kind: 'local' } as const)
}

export async function getProjectProxySettings(
  projectId: string,
  hostId?: ExecutionHostId
): Promise<ProjectProxySettings | null> {
  const target = resolveTarget(hostId)
  if (target.kind === 'local') {
    return window.api.projects.getProxySettings({ projectId })
  }
  const res = await callRuntimeRpc(
    target,
    'project.getProxySettings',
    { projectId },
    { timeoutMs: 15_000 }
  )
  return res.settings
}

export async function setProjectProxySettings(
  projectId: string,
  settings: ProjectProxyWriteSettings,
  hostId?: ExecutionHostId
): Promise<ProjectProxySettings | null> {
  const target = resolveTarget(hostId)
  if (target.kind === 'local') {
    return window.api.projects.setProxySettings({ projectId, settings })
  }
  const res = await callRuntimeRpc(
    target,
    'project.setProxySettings',
    { projectId, settings },
    { timeoutMs: 15_000 }
  )
  return res.settings
}
