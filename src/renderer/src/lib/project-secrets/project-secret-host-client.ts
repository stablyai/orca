import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type {
  ProjectConfig,
  ProjectSecretDeclaration
} from '../../../../shared/project/project-config-types'
import type { Project } from '../../../../shared/project/project-types'
import type {
  ProjectSecretBindingSummary,
  ProjectSecretCheckEntry
} from '../../../../shared/project/secrets/project-secret-types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getProjectSetupRuntimeTarget } from '@/store/projects/project-host-routing'

export type ProjectSecretBindingWriteArgs = Parameters<
  typeof window.api.projects.setSecretBinding
>[0]

export type ProjectSecretsReadinessResponse = {
  ready: boolean
  entries: ProjectSecretCheckEntry[]
  protectionGap: string | null
}

function resolveTarget(hostId?: ExecutionHostId) {
  return hostId ? getProjectSetupRuntimeTarget(hostId) : ({ kind: 'local' } as const)
}

export async function readProjectConfigOnHost(
  projectId: string,
  hostId?: ExecutionHostId
): Promise<ProjectConfig> {
  const target = resolveTarget(hostId)
  if (target.kind === 'local') {
    if (!window.api?.projects?.list) {
      throw new Error('Could not read project configuration from host.')
    }
    const listed = await window.api.projects.list()
    if (!Array.isArray(listed)) {
      throw new Error('Could not read project configuration from host.')
    }
    const found = listed.find((p) => p.id === projectId)
    if (!found) {
      throw new Error('Project was not found on the selected host.')
    }
    return found.config ?? {}
  }
  const res = await callRuntimeRpc<{ projects: Project[] }>(target, 'project.list', undefined, {
    timeoutMs: 15_000
  })
  const found = Array.isArray(res?.projects)
    ? res.projects.find((p) => p.id === projectId)
    : undefined
  if (!found) {
    throw new Error('Project was not found on the selected host.')
  }
  return found.config ?? {}
}

export async function listProjectSecretBindings(
  projectId: string,
  hostId?: ExecutionHostId
): Promise<ProjectSecretBindingSummary[]> {
  const target = resolveTarget(hostId)
  if (target.kind === 'local') {
    return window.api.projects.listSecretBindings({ projectId })
  }
  const res = await callRuntimeRpc<{ bindings: ProjectSecretBindingSummary[] }>(
    target,
    'project.listSecretBindings',
    { projectId },
    { timeoutMs: 15_000 }
  )
  return res.bindings
}

export async function syncProjectConfigToRemoteHost(
  projectId: string,
  config: ProjectConfig,
  hostId: ExecutionHostId
): Promise<void> {
  const target = resolveTarget(hostId)
  if (target.kind === 'local') {
    return
  }
  await callRuntimeRpc<{ project: Project }>(
    target,
    'project.update',
    { projectId, updates: { config } },
    { timeoutMs: 15_000 }
  )
}

export async function setProjectSecretBinding(
  args: ProjectSecretBindingWriteArgs,
  hostId?: ExecutionHostId
): Promise<ProjectSecretBindingSummary> {
  const target = resolveTarget(hostId)
  if (target.kind === 'local') {
    return window.api.projects.setSecretBinding(args)
  }
  const res = await callRuntimeRpc<{ binding: ProjectSecretBindingSummary }>(
    target,
    'project.setSecretBinding',
    args,
    { timeoutMs: 15_000 }
  )
  return res.binding
}

export async function deleteProjectSecretBinding(
  projectId: string,
  name: string,
  hostId?: ExecutionHostId
): Promise<boolean> {
  const target = resolveTarget(hostId)
  if (target.kind === 'local') {
    return window.api.projects.deleteSecretBinding({ projectId, name })
  }
  const res = await callRuntimeRpc<{ deleted: boolean }>(
    target,
    'project.deleteSecretBinding',
    { projectId, name },
    { timeoutMs: 15_000 }
  )
  return res.deleted
}

export async function checkProjectSecretsReadiness(
  args: { projectId: string; declarations: ProjectSecretDeclaration[]; fresh?: boolean },
  hostId?: ExecutionHostId
): Promise<ProjectSecretsReadinessResponse> {
  const target = resolveTarget(hostId)
  if (target.kind === 'local') {
    return window.api.projects.checkSecretsReadiness(args)
  }
  return callRuntimeRpc<ProjectSecretsReadinessResponse>(
    target,
    'project.checkSecretsReadiness',
    args,
    { timeoutMs: 20_000 }
  )
}
