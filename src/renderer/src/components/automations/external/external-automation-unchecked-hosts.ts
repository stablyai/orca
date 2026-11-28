/** Name hosts whose probes failed; no answer cannot be presented as an empty external-manager inventory. */

import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { ownerKey } from '../../../../../shared/automations/ownership/automation-owner-key'
import type { AutomationOwnerRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import {
  isOwnedSshTargetId,
  toRuntimeExecutionHostId,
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
  label: string
  /** Probe failure messages, shown on hover only. */
  reasons: string[]
  /** Null when the sidebar would not offer Remove host for it either. */
  removal: ExternalAutomationHostRemoval | null
}

/** The same host the sidebar's Remove host acts on; this computer and another server's SSH targets have none. */
export function externalAutomationHostRemoval(
  owner: AutomationOwnerRef
): ExternalAutomationHostRemoval | null {
  const { authority, selector } = owner
  let hostId: ExecutionHostId | null = null
  if (authority.kind === 'desktop' && selector.kind === 'ssh') {
    // Owned targets are hidden plumbing (recipe VMs, machines); removing one would orphan its owner.
    hostId = isOwnedSshTargetId(selector.targetId) ? null : toSshExecutionHostId(selector.targetId)
  } else if (authority.kind === 'runtime' && selector.kind === 'self') {
    hostId = toRuntimeExecutionHostId(authority.environmentId)
  }
  const target = hostId ? resolveHostRemoval(hostId) : null
  return hostId && target ? { hostId, target } : null
}

export function externalAutomationUncheckedHosts(
  failures: readonly ScopedExternalAutomationFailure[],
  entries: readonly AutomationHostCatalogEntry[],
  t: Translate = translate
): ExternalAutomationUncheckedHost[] {
  const labelByOwnerKey = new Map<string, string>()
  for (const entry of entries) {
    if (entry.owner) {
      labelByOwnerKey.set(ownerKey(entry.owner), entry.label)
    }
  }
  // Per host, not per provider: two failed providers are still one unchecked host.
  const hostByKey = new Map<string, ExternalAutomationUncheckedHost>()
  for (const failure of failures) {
    const key = ownerKey(failure.scope.owner)
    const existing = hostByKey.get(key)
    if (existing) {
      if (failure.message && !existing.reasons.includes(failure.message)) {
        existing.reasons.push(failure.message)
      }
      continue
    }
    hostByKey.set(key, {
      key,
      label:
        labelByOwnerKey.get(key) ??
        t('auto.components.automations.emptyState.unknownHost', 'this host'),
      reasons: failure.message ? [failure.message] : [],
      removal: externalAutomationHostRemoval(failure.scope.owner)
    })
  }
  return [...hostByKey.values()]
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
      {
        hostLabel: hosts[0].label
      }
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
  hosts: readonly Pick<ExternalAutomationUncheckedHost, 'label' | 'reasons'>[]
): string | undefined {
  const lines = hosts.flatMap((host) =>
    host.reasons.map((reason) => (hosts.length === 1 ? reason : `${host.label}: ${reason}`))
  )
  return lines.length > 0 ? lines.join('\n') : undefined
}
