import { describe, expect, it } from 'vitest'
import type { AutomationOwnerRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import { externalAutomationUncheckedHosts } from './external-automation-unchecked-hosts'

const desktopSelf: AutomationOwnerRef = {
  authority: { kind: 'desktop' },
  selector: { kind: 'self' }
}
const desktopSsh: AutomationOwnerRef = {
  authority: { kind: 'desktop' },
  selector: { kind: 'ssh', targetId: 'devbox-id', targetGeneration: 1 }
}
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
const entry = (owner: AutomationOwnerRef, label: string) =>
  ({ owner, label }) as AutomationHostCatalogEntry
const t = ((_key: string, fallback: string) => fallback) as never

describe('externalAutomationUncheckedHosts', () => {
  it('offers removal only for hosts the sidebar can remove', () => {
    const hosts = externalAutomationUncheckedHosts(
      [
        failure(desktopSelf, 'a'),
        failure(desktopSsh, 'b'),
        failure(serverSelf, 'c'),
        failure(serverSsh, 'd')
      ],
      [],
      t
    )

    expect(hosts.map((host) => host.removal)).toEqual([
      null,
      { hostId: 'ssh:devbox-id', target: { kind: 'ssh', targetId: 'devbox-id' } },
      { hostId: 'runtime:env-1', target: { kind: 'runtime', environmentId: 'env-1' } },
      null
    ])
  })

  it('folds several failed providers on one host into one host with every distinct reason', () => {
    const hosts = externalAutomationUncheckedHosts(
      [
        failure(desktopSsh, 'connection refused'),
        failure(desktopSsh, 'timed out'),
        failure(desktopSsh, 'connection refused')
      ],
      [entry(desktopSsh, 'devbox')],
      t
    )

    expect(hosts).toHaveLength(1)
    expect(hosts[0].label).toBe('devbox')
    expect(hosts[0].reasons).toEqual(['connection refused', 'timed out'])
  })
})
