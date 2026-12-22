import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EXTERNAL_AUTOMATION_SCOPE_CODES,
  ExternalAutomationScopeError,
  type ScopedExternalManagerListRequest
} from '../../../../../shared/automations/external/external-automation-scope'
import { buildAutomationHostCatalog } from '../hosts/automation-host-catalog'
import {
  externalAutomationScopes,
  listScopedExternalAutomationManagers
} from './external-automation-scope-client'
import { externalAutomationUncheckedHosts } from './external-automation-unchecked-hosts'

// Electron keeps only the message of a rejected invoke, prefixed with the channel.
const ipcRejection = (error: Error): Error =>
  new Error(
    `Error invoking remote method 'automations:listExternalManagerForOwner': ${error.name}: ${error.message}`
  )

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('listScopedExternalAutomationManagers', () => {
  it("treats main's hidden-target denial as not listed while other failures stay retryable", async () => {
    const { entries } = buildAutomationHostCatalog({
      desktop: {
        label: 'This computer',
        ssh: {
          targetsHydrated: true,
          targets: ['hidden', 'flaky'].map((targetId) => ({
            targetId,
            label: targetId,
            generation: 1
          })),
          removedTargetLabels: new Map(),
          connectionStatusByTargetId: new Map()
        }
      },
      runtimes: [],
      runtimeCatalogSettled: true
    })
    const hidden = entries.find(
      (entry) =>
        entry.stableRef.selector.kind === 'ssh' && entry.stableRef.selector.targetId === 'hidden'
    )
    expect(hidden?.servedBy).toBeUndefined()

    vi.stubGlobal('window', {
      api: {
        automations: {
          listExternalManagerForOwner: async ({ owner }: ScopedExternalManagerListRequest) => {
            if (owner.selector.kind !== 'ssh') {
              return { manager: null, error: null, updatedAt: 1 }
            }
            throw ipcRejection(
              owner.selector.targetId === 'hidden'
                ? new ExternalAutomationScopeError(EXTERNAL_AUTOMATION_SCOPE_CODES.targetHidden)
                : new Error('ssh: connect timed out')
            )
          }
        }
      }
    })

    const sshScopes = entries.flatMap((entry) =>
      entry.owner && entry.stableRef.selector.kind === 'ssh'
        ? [{ owner: entry.owner, provider: 'openclaw' as const }]
        : []
    )
    expect(externalAutomationScopes(entries).map((scope) => scope.owner.selector)).toEqual([
      { kind: 'self' }
    ])

    const { failures } = await listScopedExternalAutomationManagers(sshScopes)

    expect(failures.map((failure) => failure.message)).toEqual(['ssh: connect timed out'])
    expect(externalAutomationUncheckedHosts(failures, entries).map((host) => host.label)).toEqual([
      'flaky'
    ])
  })
})
