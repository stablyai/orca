import { normalizeSecretPathScope } from '../project/secrets/secret-scope-matching'

export type VaultScopeKind = 'global' | 'project' | 'folder'

export type VaultScope =
  | { kind: 'global' }
  | { kind: 'project'; projectId: string; projectName?: string }
  | { kind: 'folder'; projectId?: string; projectName?: string; pathScope: string }

export const GLOBAL_VAULT_SCOPE: VaultScope = { kind: 'global' }

export function normalizeVaultScope(raw: unknown): VaultScope {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return GLOBAL_VAULT_SCOPE
  }
  const rec = raw as Record<string, unknown>
  const projectId = typeof rec.projectId === 'string' ? rec.projectId.trim() : ''
  const projectName = typeof rec.projectName === 'string' ? rec.projectName.trim() : ''

  if (rec.kind === 'project' && projectId) {
    return {
      kind: 'project',
      projectId,
      ...(projectName ? { projectName } : {})
    }
  }
  if (rec.kind === 'folder') {
    const pathScope =
      typeof rec.pathScope === 'string' ? normalizeSecretPathScope(rec.pathScope) : undefined
    if (pathScope) {
      return {
        kind: 'folder',
        ...(projectId ? { projectId } : {}),
        ...(projectName ? { projectName } : {}),
        pathScope
      }
    }
  }
  return GLOBAL_VAULT_SCOPE
}

export function vaultScopeGroupKey(scope: VaultScope | undefined): string {
  const normalized = scope ?? GLOBAL_VAULT_SCOPE
  if (normalized.kind === 'project') {
    return `project:${normalized.projectId}`
  }
  if (normalized.kind === 'folder') {
    return `folder:${normalized.projectId ?? ''}:${normalized.pathScope}`
  }
  return 'global'
}

export function vaultScopeDisplayLabel(scope: VaultScope | undefined): string {
  const normalized = scope ?? GLOBAL_VAULT_SCOPE
  if (normalized.kind === 'project') {
    return normalized.projectName || normalized.projectId
  }
  if (normalized.kind === 'folder') {
    return normalized.projectName
      ? `${normalized.projectName} / ${normalized.pathScope}`
      : normalized.pathScope
  }
  return 'Global'
}

export function vaultScopeSortOrder(scope: VaultScope | undefined): number {
  const normalized = scope ?? GLOBAL_VAULT_SCOPE
  if (normalized.kind === 'global') {
    return 0
  }
  if (normalized.kind === 'project') {
    return 1
  }
  return 2
}
