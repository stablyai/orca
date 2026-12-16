import type { Store } from '../../persistence/loading-store/store'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { normalizeSshConfigAlias } from '../../../shared/remote-runtime/ssh/ssh-config-alias'
import { isLegacyConfigImportTarget } from '../../../shared/remote-runtime/ssh/ssh-target-source'
import { sshConfigHostsToTargets, type SshConfigHost } from '../config/ssh-config-parser'
import { isManagedOrcadSshTarget, isRuntimeOwnedSshTarget } from './ssh-target-runtime-ownership'

export function planSshConfigImport(
  store: Store,
  configHosts: SshConfigHost[],
  restored?: ReadonlySet<string>
): {
  candidates: { alias: string; candidate: SshTarget }[]
  syncableByAlias: Map<string, SshTarget>
  unresolvedAliases: string[]
} {
  // Normalize aliases consistently with picker, duplicate checks and tombstones.
  const deletedAliases = new Set(store.getDeletedSshConfigAliases().map(normalizeSshConfigAlias))
  restored?.forEach((alias) => deletedAliases.delete(alias))
  // Reconcile config/recognizable legacy imports by alias; manual aliases stay reserved.
  const syncableByAlias = new Map<string, SshTarget>()
  const manualAliases = new Set<string>()
  for (const existing of store.getSshTargets()) {
    const alias = normalizeSshConfigAlias(existing.configHost ?? existing.label)
    if (
      existing.source === 'manual' ||
      isRuntimeOwnedSshTarget(existing) ||
      isManagedOrcadSshTarget(existing) ||
      (existing.source === undefined && !isLegacyConfigImportTarget(existing))
    ) {
      manualAliases.add(alias)
      continue
    }
    if (alias && !syncableByAlias.has(alias)) {
      syncableByAlias.set(alias, existing)
    }
  }
  // The picker and importer must agree on the first alias, even if its port cannot resolve.
  const claimed = new Set([...manualAliases, ...deletedAliases])
  const importable = configHosts.filter((host) => {
    const alias = normalizeSshConfigAlias(host.host)
    if (claimed.has(alias)) {
      return false
    }
    claimed.add(alias)
    return true
  })
  const unresolvedAliases = importable
    .filter((host) => typeof host.port === 'string')
    .map((host) => host.host)
  const candidates = sshConfigHostsToTargets(importable, new Set()).map((candidate) => ({
    alias: normalizeSshConfigAlias(candidate.configHost ?? candidate.label),
    candidate
  }))
  return { candidates, syncableByAlias, unresolvedAliases }
}

/** A failed service lookup or a new deletion during route resolution must remain retryable. */
export function clearRestoredSshConfigAliases(
  store: Store,
  restored: ReadonlySet<string>,
  unresolved?: string[]
): void {
  if (!restored.size) {
    return
  }
  const failed = new Set(unresolved?.map(normalizeSshConfigAlias))
  const current = store.getDeletedSshConfigAliases()
  const completed = current.filter((raw) => {
    const alias = normalizeSshConfigAlias(raw)
    return restored.has(alias) && !failed.has(alias)
  })
  if (completed.length === current.length) {
    store.clearDeletedSshConfigAliases()
  } else {
    for (const alias of completed) {
      store.removeDeletedSshConfigAlias(alias)
    }
  }
}
