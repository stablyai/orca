import { HOSTS_BEFORE, isMethodMissing, isRefusedByHost } from '#shared/older-versions/hosts-before'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type {
  ProjectConfig,
  ProjectSecretDeclaration
} from '../../../../shared/project/project-config-types'
import type { ProjectSecretBindingSummary } from '../../../../shared/project/secrets/project-secret-types'
import type { RpcParams } from '#shared/rpc-contract/rpc-params-catalog.generated'
import type { ProjectSecretsReadinessResponse } from '../../../../shared/rpc-contract/projects/project-rpc-results'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { getProjectSetupRuntimeTarget } from '@/store/projects/project-host-routing'

export function isProjectSecretsMethodUnsupportedError(error: unknown): boolean {
  return isMethodMissing(error, HOSTS_BEFORE.v1_4_292)
}

export type ProjectSecretBindingWriteArgs = Parameters<
  typeof window.api.projects.setSecretBinding
>[0]

function resolveTarget(hostId?: ExecutionHostId) {
  return hostId ? getProjectSetupRuntimeTarget(hostId) : ({ kind: 'local' } as const)
}

export async function getProjectInfisicalAuth(projectId: string, hostId: ExecutionHostId) {
  try {
    const target = infisicalAuthTarget(hostId)
    const pairingRevision = infisicalAuthPairingRevision(hostId)
    let runtimeId: string | undefined
    const snapshot = await callRuntimeRpc(
      target,
      'project.getInfisicalAuth',
      { projectId },
      {
        expectedEnvironmentPairingRevision: pairingRevision,
        answeredBy: (id) => {
          if (target.kind === 'environment') {
            runtimeId = id
          }
        }
      }
    )
    if (typeof snapshot.connectorStamp !== 'string') {
      throw new InfisicalAuthHostUnsupportedError()
    }
    return { ...snapshot, pairingRevision, runtimeId }
  } catch (error) {
    throw infisicalAuthHostError(error)
  }
}

export async function setProjectInfisicalAuth(
  args: RpcParams<'project.setInfisicalAuth'>,
  hostId: ExecutionHostId,
  pairingRevision: number | undefined,
  runtimeId?: string
) {
  try {
    return await callRuntimeRpc(infisicalAuthTarget(hostId), 'project.setInfisicalAuth', args, {
      expectedEnvironmentPairingRevision: pairingRevision,
      expectedEnvironmentRuntimeId: runtimeId,
      timeoutMs: 20_000
    })
  } catch (error) {
    throw infisicalAuthHostError(error)
  }
}

export async function verifyProjectInfisicalAuth(
  args: RpcParams<'project.verifyInfisicalAuth'>,
  hostId: ExecutionHostId,
  pairingRevision: number | undefined,
  runtimeId: string | undefined,
  background: boolean,
  signal: AbortSignal
) {
  return callRuntimeRpc(infisicalAuthTarget(hostId), 'project.verifyInfisicalAuth', args, {
    expectedEnvironmentPairingRevision: pairingRevision,
    expectedEnvironmentRuntimeId: runtimeId,
    timeoutMs: 20_000,
    signal,
    abortableLocal: true,
    background
  })
}
export async function syncInfisicalConnectorOnHost(
  args: RpcParams<'project.syncInfisicalConnector'>,
  hostId: ExecutionHostId,
  pairingRevision: number | undefined
) {
  return callRuntimeRpc(infisicalAuthTarget(hostId), 'project.syncInfisicalConnector', args, {
    expectedEnvironmentPairingRevision: pairingRevision,
    timeoutMs: 10_000,
    background: true
  })
}

export function infisicalAuthPairingRevision(hostId: ExecutionHostId): number | undefined {
  const target = infisicalAuthTarget(hostId)
  if (target.kind !== 'environment') {
    return undefined
  }
  const revision = captureRuntimeEnvironmentRequestRevision(target.environmentId)
  if (revision === undefined) {
    throw new Error('The Infisical host pairing could not be verified.')
  }
  return revision
}

function infisicalAuthTarget(hostId: ExecutionHostId) {
  const parsed = parseExecutionHostId(hostId)
  if (!parsed || parsed.kind === 'ssh') {
    throw new Error('Connect to an Orca runtime on the selected host to configure Infisical.')
  }
  return getProjectSetupRuntimeTarget(parsed.id)
}

function infisicalAuthHostError(error: unknown): unknown {
  return isRefusedByHost(error) ? new InfisicalAuthHostUnsupportedError() : error
}

export class InfisicalAuthHostUnsupportedError extends Error {
  constructor() {
    super('This host must be updated before changing Infisical authentication.')
  }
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
): Promise<ProjectConfig | undefined> {
  const target = resolveTarget(hostId)
  if (target.kind === 'local') {
    return
  }
  const { project } = await callRuntimeRpc(
    target,
    'project.update',
    { projectId, updates: { config, preserveInfisicalConnector: true } },
    { timeoutMs: 15_000 }
  )
  return project.config
}

export async function setProjectSecretBinding(
  args: ProjectSecretBindingWriteArgs,
  hostId?: ExecutionHostId
): Promise<ProjectSecretBindingSummary> {
  const target = resolveTarget(hostId)
  if (target.kind === 'local') {
    return window.api.projects.setSecretBinding(args)
  }
  const res = await callRuntimeRpc(target, 'project.setSecretBinding', args, { timeoutMs: 15_000 })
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
  const res = await callRuntimeRpc(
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
  return callRuntimeRpc(target, 'project.checkSecretsReadiness', args, { timeoutMs: 20_000 })
}
