import type { ProjectSecretConnectorsConfig } from '../../../shared/project/project-config-types'
import type { Project } from '../../../shared/project/project-types'
import { getHostLocalProjectId } from '../../../shared/project/host-setup/project-host-setup-projection'
import type { HostProjectSecretBinding } from '../../../shared/project/secrets/project-secret-types'
import { takeBindingWithShadows } from './bitbucket-binding-fold'

// The caller supplies the trusted catalog row separately from any IPC/RPC input.
export function previousScope(projectId: string, project?: Project): string | undefined {
  const repoId = project?.promotedFromRepoId
  return repoId &&
    project?.id === projectId &&
    !project.isStandalone &&
    project.sourceRepoIds.length === 1 &&
    project.sourceRepoIds[0] === repoId
    ? getHostLocalProjectId(repoId)
    : undefined
}

export function scopedBindings(
  bindings: HostProjectSecretBinding[],
  projectId: string,
  project?: Project
): HostProjectSecretBinding[] {
  const direct = bindings.filter((entry) => entry.projectId === projectId)
  const previousId = previousScope(projectId, project)
  if (!previousId) {
    return direct
  }
  const names = new Set(direct.map((entry) => entry.name))
  return [
    ...direct,
    ...bindings.filter((entry) => entry.projectId === previousId && !names.has(entry.name))
  ]
}

export function takeScopedBinding(
  bindings: HostProjectSecretBinding[],
  projectId: string,
  name: string,
  project?: Project
): ReturnType<typeof takeBindingWithShadows<HostProjectSecretBinding>> {
  // Replacing or revoking a binding must also retire any shadowed local value.
  const taken = takeBindingWithShadows(bindings, projectId, name)
  const previousId = previousScope(projectId, project)
  if (previousId) {
    const local = takeBindingWithShadows(taken.kept, previousId, name)
    taken.removed.push(...local.removed)
    taken.kept = local.kept
  }
  return taken
}

export function bindingsForConnectors(
  bindings: HostProjectSecretBinding[],
  connectors?: ProjectSecretConnectorsConfig
): HostProjectSecretBinding[] {
  const awsConn = connectors?.awsSecretsManager
  const opConn = connectors?.onepassword
  return bindings
    .filter((entry) => {
      if (entry.value.kind === 'aws-secrets-manager' && !awsConn?.enabled) {
        return false
      }
      if (entry.value.kind === 'onepassword' && !opConn?.enabled) {
        return false
      }
      return true
    })
    .map((entry): HostProjectSecretBinding => {
      if (entry.value.kind === 'aws-secrets-manager' && awsConn?.enabled) {
        return {
          ...entry,
          value: {
            ...entry.value,
            region: entry.value.region || awsConn.region,
            ...(entry.value.profile || awsConn.localProfile
              ? { profile: entry.value.profile || awsConn.localProfile }
              : {})
          }
        }
      }
      if (entry.value.kind === 'onepassword' && opConn?.enabled && !entry.value.account) {
        return {
          ...entry,
          value: {
            ...entry.value,
            ...(opConn.account ? { account: opConn.account } : {})
          }
        }
      }
      return entry
    })
}
