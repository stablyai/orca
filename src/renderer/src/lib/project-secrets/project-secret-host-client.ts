import { orLostAnswer } from '#shared/backend/backend-document-ipc'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectConfig, ProjectSecretDeclaration } from '#shared/project/project-config-types'
import type { ProjectSecretBindingSummary } from '#shared/project/secrets/project-secret-types'
import type { ProjectSecretsReadinessResponse } from '#shared/rpc-contract/projects/project-rpc-results'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getProjectSetupRuntimeTarget } from '@/store/projects/project-host-routing'

export function isProjectSecretsMethodUnsupportedError(error: unknown): boolean {
  return isMethodMissing(error, HOSTS_BEFORE.v1_4_292)
}

type ProjectSecretBindingWriteArgs = Parameters<typeof window.api.projects.setSecretBinding>[0]

function resolveTarget(hostId?: ExecutionHostId) {
  return hostId ? getProjectSetupRuntimeTarget(hostId) : ({ kind: 'local' } as const)
}

export async function listProjectSecretBindings(
  projectId: string,
  hostId?: ExecutionHostId
): Promise<ProjectSecretBindingSummary[]> {
  const target = resolveTarget(hostId)
  if (target.kind === 'local') {
    return window.api.projects.listSecretBindings({ projectId })
  }
  const res = await callRuntimeRpc(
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
  await callRuntimeRpc(
    target,
    'project.update',
    { projectId, updates: { config } },
    { timeoutMs: 15_000 }
  )
}

export async function setProjectSecretBinding(
  args: ProjectSecretBindingWriteArgs,
  hostId?: ExecutionHostId,
  beforeSend?: () => void
): Promise<ProjectSecretBindingSummary> {
  const target = resolveTarget(hostId)
  if (target.kind === 'local') {
    return orLostAnswer(window.api.projects.setSecretBinding(args))
  }
  const res = await callRuntimeRpc(target, 'project.setSecretBinding', args, {
    timeoutMs: 15_000,
    beforeSend
  })
  return res.binding
}

export async function deleteProjectSecretBinding(
  projectId: string,
  name: string,
  hostId?: ExecutionHostId,
  beforeSend?: () => void
): Promise<boolean> {
  const target = resolveTarget(hostId)
  if (target.kind === 'local') {
    return orLostAnswer(window.api.projects.deleteSecretBinding({ projectId, name }))
  }
  const res = await callRuntimeRpc(
    target,
    'project.deleteSecretBinding',
    { projectId, name },
    { timeoutMs: 15_000, beforeSend }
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
  return callRuntimeRpc(target, 'project.checkSecretsReadiness', args, { timeoutMs: 20_000 })
}
