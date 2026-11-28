import { describe, expect, it } from 'vitest'
import type { AutomationOwnerRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import type { ExternalAutomationScope } from './external-automation-scope-client'
import {
  externalAutomationHostRemoval,
  externalAutomationUncheckedHosts
} from './external-automation-unchecked-hosts'

const desktopSsh = (targetId: string): AutomationOwnerRef => ({
  authority: { kind: 'desktop' },
  selector: { kind: 'ssh', targetId, targetGeneration: 1 }
})
const runtime = { kind: 'runtime', environmentId: 'env-1', pairingRevision: 1 } as const

describe('externalAutomationHostRemoval', () => {
  it('offers Remove only for hosts the sidebar can remove', () => {
    expect(externalAutomationHostRemoval(desktopSsh('devbox'))).toEqual({
      hostId: 'ssh:devbox',
      target: { kind: 'ssh', targetId: 'devbox' }
    })
    expect(
      externalAutomationHostRemoval({ authority: runtime, selector: { kind: 'self' } })
    ).toEqual({ hostId: 'runtime:env-1', target: { kind: 'runtime', environmentId: 'env-1' } })
    // This computer, another server's SSH target, and owned plumbing must never be removable here.
    expect(
      externalAutomationHostRemoval({ authority: { kind: 'desktop' }, selector: { kind: 'self' } })
    ).toBeNull()
    expect(
      externalAutomationHostRemoval({
        authority: runtime,
        selector: { kind: 'ssh', targetId: 'devbox', targetGeneration: 1 }
      })
    ).toBeNull()
    expect(externalAutomationHostRemoval(desktopSsh('runtime-ssh-vm-1'))).toBeNull()
    expect(externalAutomationHostRemoval(desktopSsh('machine-1'))).toBeNull()
  })
})

describe('externalAutomationUncheckedHosts', () => {
  it('folds failed providers into one host and keeps each distinct reason', () => {
    const scope = (provider: string) =>
      ({ owner: desktopSsh('devbox'), provider }) as ExternalAutomationScope
    const hosts = externalAutomationUncheckedHosts(
      [
        { scope: scope('a'), message: 'Timed out' },
        { scope: scope('b'), message: 'Timed out' },
        { scope: scope('c'), message: 'Permission denied' }
      ],
      []
    )
    expect(hosts).toHaveLength(1)
    expect(hosts[0].reasons).toEqual(['Timed out', 'Permission denied'])
  })
})
