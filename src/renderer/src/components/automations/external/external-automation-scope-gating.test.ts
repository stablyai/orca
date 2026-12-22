import { describe, expect, it } from 'vitest'
import { EXTERNAL_AUTOMATION_SCOPE_CODES } from '../../../../../shared/automations/external/external-automation-scope'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import {
  externalAutomationProbeOwners,
  resolveExternalAutomationScopeGate
} from './external-automation-scope-gating'
import { externalAutomationScopes } from './external-automation-scope-client'

function sshEntry(targetId: string): AutomationHostCatalogEntry {
  const authority = { kind: 'desktop' } as const
  const selector = { kind: 'ssh', targetId } as const
  return {
    stableRef: { authority, selector },
    owner: { authority, selector: { ...selector, targetGeneration: 1 } },
    stableKey: `host:desktop:ssh:${targetId}`,
    label: targetId,
    authorityLabel: 'This computer',
    kind: 'ssh',
    catalogState: 'authoritative',
    authorityHealth: 'fresh',
    executionHealth: 'connected',
    querySupport: 'scoped'
  }
}

function localEntry(): AutomationHostCatalogEntry {
  const authority = { kind: 'desktop' } as const
  const selector = { kind: 'self' } as const
  return {
    stableRef: { authority, selector },
    owner: { authority, selector },
    stableKey: 'host:desktop:self',
    label: 'This computer',
    authorityLabel: 'This computer',
    kind: 'self',
    catalogState: 'authoritative',
    authorityHealth: 'fresh',
    executionHealth: 'connected',
    querySupport: 'scoped'
  }
}

describe('externalAutomationScopeGate', () => {
  it('skips managed and plain desktop SSH targets while keeping this computer', () => {
    const managed = { ...sshEntry('managed'), servedBy: 'host:runtime:server:self' }
    const plain = sshEntry('plain')
    const local = localEntry()

    expect(resolveExternalAutomationScopeGate(managed)).toEqual({
      status: 'not-listed',
      probeOwner: null,
      code: EXTERNAL_AUTOMATION_SCOPE_CODES.targetHidden
    })
    expect(resolveExternalAutomationScopeGate(plain)).toEqual({
      status: 'not-listed',
      probeOwner: null,
      code: null
    })
    expect(externalAutomationProbeOwners([managed, plain, local])).toEqual([local.owner])
    expect(externalAutomationScopes([managed, plain, local])).toEqual([
      { owner: local.owner, provider: 'openclaw' }
    ])
  })
})
