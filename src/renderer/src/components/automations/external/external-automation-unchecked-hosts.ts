/** Name hosts whose probes failed; no answer cannot be presented as an empty external-manager inventory. */

import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { AutomationOwnerRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import { ownerKey } from '../../../../../shared/automations/ownership/automation-owner-key'
import type { HostRemovalTarget } from '../../sidebar/host-lifecycle/host-rename-remove'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import { getExternalAutomationErrorMessage } from './external-automation-error-copy'
import type { ScopedExternalAutomationFailure } from './external-automation-scope-client'

export type ExternalAutomationUncheckedHostRemoval = {
  hostId: ExecutionHostId
  target: NonNullable<HostRemovalTarget>
}

export type ExternalAutomationUncheckedHost = {
  key: string
  label: string
  /** One per failed provider, deduplicated. */
  reasons: string[]
  entry: AutomationHostCatalogEntry | null
  removal: ExternalAutomationUncheckedHostRemoval | null
}

export type ExternalAutomationUncheckedSummary = {
  text: string
  hosts: readonly ExternalAutomationUncheckedHost[]
}

/**
 * Only a host this desktop can remove right now: this computer and a server's own SSH targets never qualify, nor a
 * host missing from the catalog or a direct SSH target that a managed Orca server now serves (main refuses it).
 */
export function externalAutomationUncheckedHostRemoval(
  owner: AutomationOwnerRef,
  entry: AutomationHostCatalogEntry | null
): ExternalAutomationUncheckedHostRemoval | null {
  if (!entry || entry.catalogState === 'removed') {
    return null
  }
  if (owner.authority.kind === 'desktop') {
    if (owner.selector.kind !== 'ssh' || entry.servedBy !== undefined) {
      return null
    }
    const targetId = owner.selector.targetId
    return { hostId: toSshExecutionHostId(targetId), target: { kind: 'ssh', targetId } }
  }
  if (owner.selector.kind !== 'self') {
    return null
  }
  const environmentId = owner.authority.environmentId
  return {
    hostId: toRuntimeExecutionHostId(environmentId),
    target: { kind: 'runtime', environmentId }
  }
}

export type RemovableUncheckedHost = ExternalAutomationUncheckedHost & {
  removal: ExternalAutomationUncheckedHostRemoval
}

export function isRemovableUncheckedHost(
  host: ExternalAutomationUncheckedHost
): host is RemovableUncheckedHost {
  return host.removal !== null
}

/** A selection made before the data changed stays valid only while the same host incarnation is still removable. */
export function currentRemovableUncheckedHost(
  summary: ExternalAutomationUncheckedSummary | null,
  selectedKey: string | null
): RemovableUncheckedHost | null {
  const host = summary?.hosts.find((candidate) => candidate.key === selectedKey)
  return host && isRemovableUncheckedHost(host) ? host : null
}

export function externalAutomationUncheckedHosts(
  failures: readonly ScopedExternalAutomationFailure[],
  entries: readonly AutomationHostCatalogEntry[],
  t: Translate = translate
): ExternalAutomationUncheckedHost[] {
  const entryByOwnerKey = new Map<string, AutomationHostCatalogEntry>()
  for (const entry of entries) {
    if (entry.owner) {
      entryByOwnerKey.set(ownerKey(entry.owner), entry)
    }
  }
  const hosts = new Map<string, ExternalAutomationUncheckedHost>()
  // Per host, not per provider: two failed providers are still one unchecked host.
  for (const failure of failures) {
    const key = ownerKey(failure.scope.owner)
    const reason = getExternalAutomationErrorMessage(failure.message, t)
    const existing = hosts.get(key)
    if (existing) {
      if (reason && !existing.reasons.includes(reason)) {
        existing.reasons.push(reason)
      }
      continue
    }
    const entry = entryByOwnerKey.get(key) ?? null
    hosts.set(key, {
      key,
      label: entry?.label ?? t('auto.components.automations.emptyState.unknownHost', 'this host'),
      reasons: reason ? [reason] : [],
      entry,
      removal: externalAutomationUncheckedHostRemoval(failure.scope.owner, entry)
    })
  }
  return [...hosts.values()]
}

/** Distinct from the empty state on purpose: unchecked is not the same as clean. */
export function externalAutomationUncheckedSummary(
  failures: readonly ScopedExternalAutomationFailure[],
  entries: readonly AutomationHostCatalogEntry[],
  t: Translate = translate
): ExternalAutomationUncheckedSummary | null {
  const hosts = externalAutomationUncheckedHosts(failures, entries, t)
  if (hosts.length === 0) {
    return null
  }
  const text =
    hosts.length === 1
      ? t('auto.components.automations.externalScope.uncheckedHost', "Couldn't check {{host}}", {
          host: hosts[0].label
        })
      : t(
          'auto.components.automations.externalScope.uncheckedHostCount',
          "Couldn't check {{count}} hosts",
          { count: hosts.length, defaultValue_one: "Couldn't check {{count}} host" }
        )
  return { text, hosts }
}
