import { describe, expect, it } from 'vitest'
import type { AutomationOwnerRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import type { ExternalAutomationScope } from './external-automation-scope-client'
import {
  externalAutomationHostRemoval,
  externalAutomationUncheckedHosts
} from './external-automation-unchecked-hosts'

const desktopSsh = (targetId: string): AutomationOwnerRef => ({
  authority: { kind: 'desktop' },
  selector: { kind: 'ssh', targetId, targetGeneration: 1 }
})
const sshEntry = (
  overrides: Partial<AutomationHostCatalogEntry> = {}
): AutomationHostCatalogEntry => ({
  stableRef: { authority: { kind: 'desktop' }, selector: { kind: 'ssh', targetId: 'devbox' } },
  owner: desktopSsh('devbox'),
  stableKey: 'host:desktop:ssh:devbox',
  label: 'devbox',
  authorityLabel: 'This computer',
  kind: 'ssh',
  catalogState: 'authoritative',
  authorityHealth: 'fresh',
  executionHealth: 'connected',
  querySupport: 'scoped',
  ...overrides
})

describe('externalAutomationHostRemoval', () => {
  it('offers Remove only for a listed plain desktop SSH host', () => {
    expect(externalAutomationHostRemoval(desktopSsh('devbox'), sshEntry())).toEqual({
      hostId: 'ssh:devbox',
      target: { kind: 'ssh', targetId: 'devbox' }
    })
    // Main refuses a managed server's host only after the dialog may already have cleared workspaces.
    expect(
      externalAutomationHostRemoval(desktopSsh('devbox'), sshEntry({ servedBy: 'host:runtime' }))
    ).toBeNull()
    // No current catalog entry, or one that is not proven live, is not a removal target.
    expect(externalAutomationHostRemoval(desktopSsh('devbox'), undefined)).toBeNull()
    expect(
      externalAutomationHostRemoval(desktopSsh('devbox'), sshEntry({ catalogState: 'removed' }))
    ).toBeNull()
    // This computer, another server's SSH target, and owned plumbing.
    expect(
      externalAutomationHostRemoval(
        { authority: { kind: 'desktop' }, selector: { kind: 'self' } },
        sshEntry({ kind: 'self' })
      )
    ).toBeNull()
    expect(
      externalAutomationHostRemoval(
        {
          authority: { kind: 'runtime', environmentId: 'env-1', pairingRevision: 1 },
          selector: { kind: 'ssh', targetId: 'devbox', targetGeneration: 1 }
        },
        sshEntry()
      )
    ).toBeNull()
    expect(externalAutomationHostRemoval(desktopSsh('runtime-ssh-vm-1'), sshEntry())).toBeNull()
    expect(externalAutomationHostRemoval(desktopSsh('machine-1'), sshEntry())).toBeNull()
  })
})

describe('externalAutomationUncheckedHosts', () => {
  it('folds failed providers into one host and keeps each distinct, non-blank reason', () => {
    const scope: ExternalAutomationScope = { owner: desktopSsh('devbox'), provider: 'openclaw' }
    const hosts = externalAutomationUncheckedHosts(
      [
        { scope, message: 'Timed out' },
        { scope, message: 'Timed out' },
        { scope, message: '  ' },
        { scope, message: 'Permission denied' }
      ],
      []
    )
    expect(hosts).toHaveLength(1)
    expect(hosts[0].reasons).toEqual(['Timed out', 'Permission denied'])
    expect(hosts[0].label).toBeNull()
    expect(hosts[0].removal).toBeNull()
  })
})
