import type { Store } from '../../persistence/loading-store/store'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { normalizeSshConfigAlias } from '../../../shared/remote-runtime/ssh/ssh-config-alias'
import { isSshConfigSourcedTarget } from '../../../shared/remote-runtime/ssh/ssh-target-source'
import { sshConfigHostsToTargets, type SshConfigHost } from '../config/ssh-config-parser'
import { isRuntimeOwnedSshTarget, isManagedOrcadSshTarget } from './ssh-target-runtime-ownership'

// Which config candidates an import considers, and which existing config targets they update.
export function planSshConfigImport(
  store: Store,
  configHosts: SshConfigHost[],
  originals?: ReadonlyMap<string, SshTarget>
): {
  skippedConflicts: number
  candidates: { alias: string; candidate: SshTarget }[]
  syncableByAlias: Map<string, SshTarget>
} {
  // Normalize aliases consistently with picker, duplicate checks and tombstones.
  const deletedAliases = new Set(
    store.getDeletedSshConfigAliases().map((alias) => normalizeSshConfigAlias(alias))
  )
  // Reconcile config/recognizable legacy imports by alias; manual aliases stay reserved.
  const syncableByAlias = new Map<string, SshTarget>()
  const manualAliases = new Set<string>()
  const converted = new Set<string>()
  for (const existing of store.getSshTargets()) {
    const alias = normalizeSshConfigAlias(existing.configHost ?? existing.label)
    if (
      !isSshConfigSourcedTarget(existing) ||
      isRuntimeOwnedSshTarget(existing) ||
      isManagedOrcadSshTarget(existing)
    ) {
      const original = originals?.get(existing.id)
      if (
        existing.source === 'manual' &&
        original &&
        isSshConfigSourcedTarget(original) &&
        normalizeSshConfigAlias(original.configHost ?? original.label) === alias
      ) {
        converted.add(alias)
      }
      manualAliases.add(alias)
      continue
    }
    if (alias && !syncableByAlias.has(alias)) {
      syncableByAlias.set(alias, existing)
    }
  }
  const candidates: { alias: string; candidate: SshTarget }[] = []
  // Guard duplicates independently of parser deduplication.
  const processedAliases = new Set<string>()
  // Let parsing deduplicate config internally; reconcile all candidates against existing targets here.
  let skippedConflicts = 0
  for (const candidate of sshConfigHostsToTargets(configHosts, new Set())) {
    const alias = normalizeSshConfigAlias(candidate.configHost ?? candidate.label)
    // A manual target owns its alias, and a deleted config host stays deleted until re-added or re-adopted.
    if (deletedAliases.has(alias) || processedAliases.has(alias)) {
      continue
    }
    processedAliases.add(alias)
    if (manualAliases.has(alias)) {
      if (converted.has(alias)) {
        skippedConflicts++
      }
      continue
    }
    candidates.push({ alias, candidate })
  }
  return { candidates, syncableByAlias, skippedConflicts }
}
