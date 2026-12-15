import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import type { AutomationOwnerRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import {
  currentRemovableUncheckedHost,
  externalAutomationUncheckedHosts,
  externalAutomationUncheckedSummary
} from './external-automation-unchecked-hosts'

const desktopSelf: AutomationOwnerRef = {
  authority: { kind: 'desktop' },
  selector: { kind: 'self' }
}
const sshOwner = (targetId: string, targetGeneration = 1): AutomationOwnerRef => ({
  authority: { kind: 'desktop' },
  selector: { kind: 'ssh', targetId, targetGeneration }
})
const serverSelf: AutomationOwnerRef = {
  authority: { kind: 'runtime', environmentId: 'env-1', pairingRevision: 1 },
  selector: { kind: 'self' }
}
const serverSsh: AutomationOwnerRef = {
  authority: { kind: 'runtime', environmentId: 'env-1', pairingRevision: 1 },
  selector: { kind: 'ssh', targetId: 'laptop-id', targetGeneration: 1 }
}

const failure = (owner: AutomationOwnerRef, message: string) => ({
  scope: { owner, provider: 'openclaw' as const },
  message
})
const entry = (
  owner: AutomationOwnerRef,
  label: string,
  extra: Partial<AutomationHostCatalogEntry> = {}
): AutomationHostCatalogEntry =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial catalog entry; these helpers read only owner, label, catalogState and servedBy.
  ({ owner, label, catalogState: 'authoritative', ...extra }) as AutomationHostCatalogEntry
const t: Translate = (_key, fallback) => fallback

describe('externalAutomationUncheckedHosts', () => {
  it('offers removal only for a current host this desktop can remove', () => {
    const devbox = sshOwner('devbox-id')
    const managed = sshOwner('managed-id')
    const gone = sshOwner('gone-id')
    const removed = sshOwner('removed-id')
    const hosts = externalAutomationUncheckedHosts(
      [desktopSelf, devbox, managed, gone, removed, serverSelf, serverSsh].map((owner) =>
        failure(owner, 'x')
      ),
      [
        entry(desktopSelf, 'This computer'),
        entry(devbox, 'devbox'),
        entry(managed, 'build-server', { servedBy: 'host:runtime:env-2:self' }),
        entry(removed, 'old-box', { catalogState: 'removed' }),
        entry(serverSelf, 'server'),
        entry(serverSsh, 'laptop')
      ],
      t
    )

    expect(hosts.map((host) => host.removal)).toEqual([
      null,
      { hostId: 'ssh:devbox-id', target: { kind: 'ssh', targetId: 'devbox-id' } },
      null,
      null,
      null,
      { hostId: 'runtime:env-1', target: { kind: 'runtime', environmentId: 'env-1' } },
      null
    ])
  })

  it('folds several failed providers on one host into one host with every distinct reason', () => {
    const devbox = sshOwner('devbox-id')
    const hosts = externalAutomationUncheckedHosts(
      [
        failure(devbox, 'connection refused'),
        failure(devbox, 'timed out'),
        failure(devbox, 'connection refused')
      ],
      [entry(devbox, 'devbox')],
      t
    )

    expect(hosts).toHaveLength(1)
    expect(hosts[0].label).toBe('devbox')
    expect(hosts[0].reasons).toEqual(['connection refused', 'timed out'])
  })
})

describe('currentRemovableUncheckedHost', () => {
  const devbox = sshOwner('devbox-id')
  const summaryFor = (owner: AutomationOwnerRef, extra: Partial<AutomationHostCatalogEntry> = {}) =>
    externalAutomationUncheckedSummary([failure(owner, 'x')], [entry(owner, 'devbox', extra)], t)
  const selectedKey = summaryFor(devbox)!.hosts[0].key

  it('keeps a selection while the same host is still removable', () => {
    expect(currentRemovableUncheckedHost(summaryFor(devbox), selectedKey)?.label).toBe('devbox')
  })

  it('drops a selection once its host is gone, re-added or served by a managed server', () => {
    expect(currentRemovableUncheckedHost(null, selectedKey)).toBeNull()
    expect(
      currentRemovableUncheckedHost(summaryFor(sshOwner('devbox-id', 2)), selectedKey)
    ).toBeNull()
    expect(
      currentRemovableUncheckedHost(
        summaryFor(devbox, { servedBy: 'host:runtime:env-2:self' }),
        selectedKey
      )
    ).toBeNull()
  })
})
