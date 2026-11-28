/** Name hosts whose probes failed; no answer cannot be presented as an empty external-manager inventory. */

import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { ownerKey } from '../../../../../shared/automations/ownership/automation-owner-key'
import type { AutomationOwnerRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import {
  isOwnedSshTargetId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  resolveHostRemoval,
  type HostRemovalTarget
} from '../../sidebar/host-lifecycle/host-rename-remove'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import type { ScopedExternalAutomationFailure } from './external-automation-scope-client'

export type ExternalAutomationHostRemoval = {
  hostId: ExecutionHostId
  target: NonNullable<HostRemovalTarget>
}

export type ExternalAutomationUncheckedHost = {
  key: string
  /** Null when the catalog has no name for it; render with `externalAutomationUncheckedHostLabel`. */
  label: string | null
  /** Probe failure messages, shown on hover or focus only. */
  reasons: string[]
  /** Null when the sidebar would not offer Remove host for it either. */
  removal: ExternalAutomationHostRemoval | null
}

/** Only a plain desktop SSH host the catalog currently lists; this computer, managed-server hosts and owned plumbing have none. */
export function externalAutomationHostRemoval(
  owner: AutomationOwnerRef,
  entry: AutomationHostCatalogEntry | undefined
): ExternalAutomationHostRemoval | null {
  const { authority, selector } = owner
  if (
    authority.kind !== 'desktop' ||
    selector.kind !== 'ssh' ||
    // Owned targets are hidden plumbing (recipe VMs, machines); removing one would orphan its owner.
    isOwnedSshTargetId(selector.targetId) ||
    entry?.kind !== 'ssh' ||
    entry.catalogState !== 'authoritative' ||
    // Main refuses a managed server's host, but only after the dialog's optional workspace cleanup.
    entry.servedBy !== undefined
  ) {
    return null
  }
  const hostId = toSshExecutionHostId(selector.targetId)
  const target = resolveHostRemoval(hostId)
  return target ? { hostId, target } : null
}

export function externalAutomationUncheckedHosts(
  failures: readonly ScopedExternalAutomationFailure[],
  entries: readonly AutomationHostCatalogEntry[]
): ExternalAutomationUncheckedHost[] {
  const entryByOwnerKey = new Map<string, AutomationHostCatalogEntry>()
  for (const entry of entries) {
    if (entry.owner) {
      entryByOwnerKey.set(ownerKey(entry.owner), entry)
    }
  }
  // Per host, not per provider: two failed providers are still one unchecked host.
  const hostByKey = new Map<string, ExternalAutomationUncheckedHost>()
  for (const failure of failures) {
    const key = ownerKey(failure.scope.owner)
    const reason = failure.message.trim()
    const existing = hostByKey.get(key)
    if (existing) {
      if (reason && !existing.reasons.includes(reason)) {
        existing.reasons.push(reason)
      }
      continue
    }
    const entry = entryByOwnerKey.get(key)
    hostByKey.set(key, {
      key,
      label: entry?.label ?? null,
      reasons: reason ? [reason] : [],
      removal: externalAutomationHostRemoval(failure.scope.owner, entry)
    })
  }
  return [...hostByKey.values()]
}

export function externalAutomationUncheckedHostLabel(
  host: Pick<ExternalAutomationUncheckedHost, 'label'>,
  t: Translate = translate
): string {
  return host.label ?? t('auto.components.automations.emptyState.unknownHost', 'this host')
}

/** Distinct from the empty state on purpose: unchecked is not the same as clean. */
export function externalAutomationUncheckedSummary(
  hosts: readonly Pick<ExternalAutomationUncheckedHost, 'label'>[],
  t: Translate = translate
): string | null {
  if (hosts.length === 0) {
    return null
  }
  if (hosts.length === 1) {
    return t(
      'auto.components.automations.externalScope.couldNotCheckHost',
      "Couldn't check {{hostLabel}}",
      { hostLabel: externalAutomationUncheckedHostLabel(hosts[0], t) }
    )
  }
  return t(
    'auto.components.automations.externalScope.couldNotCheckHostCount',
    "Couldn't check {{count}} hosts",
    {
      count: hosts.length,
      defaultValue_one: "Couldn't check {{count}} host"
    }
  )
}

/** Hover text: the reason alone for one host, prefixed with its host name for several. */
export function externalAutomationUncheckedReasons(
  hosts: readonly Pick<ExternalAutomationUncheckedHost, 'label' | 'reasons'>[],
  t: Translate = translate
): string | undefined {
  const lines = hosts.flatMap((host) =>
    host.reasons.map((reason) =>
      hosts.length === 1 ? reason : `${externalAutomationUncheckedHostLabel(host, t)}: ${reason}`
    )
  )
  return lines.length > 0 ? lines.join('\n') : undefined
}
