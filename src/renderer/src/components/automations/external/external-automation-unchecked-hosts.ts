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

/** Mirrors the sidebar's "Remove host…": this computer and a server's own SSH targets cannot be removed from here. */
export function externalAutomationUncheckedHostRemoval(
  owner: AutomationOwnerRef
): ExternalAutomationUncheckedHostRemoval | null {
  if (owner.authority.kind === 'desktop') {
    if (owner.selector.kind !== 'ssh') {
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
    const existing = hosts.get(key)
    if (existing) {
      if (failure.message && !existing.reasons.includes(failure.message)) {
        existing.reasons.push(failure.message)
      }
      continue
    }
    const entry = entryByOwnerKey.get(key) ?? null
    hosts.set(key, {
      key,
      label: entry?.label ?? t('auto.components.automations.emptyState.unknownHost', 'this host'),
      reasons: failure.message ? [failure.message] : [],
      entry,
      removal: externalAutomationUncheckedHostRemoval(failure.scope.owner)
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
