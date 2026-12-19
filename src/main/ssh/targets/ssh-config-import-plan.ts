import type { Store } from '../../persistence/loading-store/store'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { normalizeSshConfigAlias } from '../../../shared/remote-runtime/ssh/ssh-config-alias'
import {
  inheritedAgentFallback,
  isLegacyConfigImportTarget
} from '../../../shared/remote-runtime/ssh/ssh-target-source'
import { sshConfigHostsToTargets, type SshConfigHost } from '../config/ssh-config-parser'
import { isManagedOrcadSshTarget, isRuntimeOwnedSshTarget } from './ssh-target-runtime-ownership'

export function planSshConfigImport(
  store: Store,
  configHosts: SshConfigHost[],
  restored?: ReadonlySet<string>
): {
  candidates: { alias: string; candidate: SshTarget }[]
  syncableByAlias: Map<string, SshTarget>
  unresolved: SshConfigHost[]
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
  const unresolved = importable.filter((host) => typeof host.port === 'string')
  const candidates = sshConfigHostsToTargets(importable, new Set()).map((candidate) => ({
    alias: normalizeSshConfigAlias(candidate.configHost ?? candidate.label),
    candidate
  }))
  return { candidates, syncableByAlias, unresolved }
}

function fallbackAgent(host: SshConfigHost | SshTarget): string | undefined {
  return host.inheritedIdentityAgent
    ? inheritedAgentFallback(host.identityAgent, host.fallbackIdentityAgent)
    : host.identityAgent
}

/** A failed service lookup cannot restore revoked credentials or install replacements on the old port. */
export function restrictUnresolvedSshTargets(
  store: Store,
  plan: ReturnType<typeof planSshConfigImport>
): string[] {
  for (const host of plan.unresolved) {
    const existing = plan.syncableByAlias.get(normalizeSshConfigAlias(host.host))
    if (!existing) {
      continue
    }
    const restrictions: Partial<SshTarget> = {}
    const restrict = <K extends keyof SshTarget>(key: K, value: SshTarget[K]): void => {
      if (existing[key] !== value) {
        restrictions[key] = value
      }
    }
    const agent = fallbackAgent(host)
    if (agent?.toLowerCase() === 'none' || agent !== fallbackAgent(existing)) {
      restrict('identityAgent', 'none')
      restrict('inheritedIdentityAgent', undefined)
      restrict('fallbackIdentityAgent', undefined)
    }
    const file = host.inheritedIdentityFile ? undefined : host.identityFile
    const previous = existing.inheritedIdentityFile ? undefined : existing.identityFile
    if (host.identityFileNone || host.fallbackRestrictions?.identityFileNone || file !== previous) {
      restrict('identityFileNone', true)
      restrict('identityFile', undefined)
      restrict('inheritedIdentityFile', undefined)
    }
    if (host.identitiesOnly || host.fallbackRestrictions?.identitiesOnly) {
      restrict('identitiesOnly', true)
    }
    if (
      host.gssapiAuthentication === false ||
      host.fallbackRestrictions?.gssapiAuthentication === false
    ) {
      restrict('gssapiAuthentication', false)
    }
    if (Object.keys(restrictions).length > 0) {
      store.updateSshTarget(existing.id, restrictions)
    }
  }
  return plan.unresolved.map((host) => host.host)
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
