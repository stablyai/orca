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

describe('externalAutomationScopeGate', () => {
  it('skips the managed SSH target that main rejects as hidden', () => {
    const managed = { ...sshEntry('managed'), servedBy: 'host:runtime:server:self' }
    const plain = sshEntry('plain')

    expect(resolveExternalAutomationScopeGate(managed)).toEqual({
      status: 'not-listed',
      probeOwner: null,
      code: EXTERNAL_AUTOMATION_SCOPE_CODES.targetHidden
    })
    expect(externalAutomationProbeOwners([managed, plain])).toEqual([plain.owner])
    expect(externalAutomationScopes([managed, plain])).toEqual([
      { owner: plain.owner, provider: 'openclaw' }
    ])
  })
})
