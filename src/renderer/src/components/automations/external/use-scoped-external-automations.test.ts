// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AutomationOwnerRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import { externalAutomationScopeKey } from './external-automation-scope-keys'
import { useScopedExternalAutomations } from './use-scoped-external-automations'

const owner: AutomationOwnerRef = { authority: { kind: 'desktop' }, selector: { kind: 'self' } }
const entries = [
  {
    owner,
    stableRef: { authority: { kind: 'desktop' }, selector: { kind: 'self' } },
    kind: 'self',
    label: 'This computer'
  } as AutomationHostCatalogEntry
]
const scopeKey = externalAutomationScopeKey({ owner, provider: 'openclaw' })

type Entry = { manager: null; error: string | null; updatedAt: number }

// Main's manager cache in miniature: a plain read replays the cached answer, `refresh` probes again.
let cached: Entry | null
let probe: () => Promise<Entry>

beforeEach(() => {
  cached = null
  probe = async () => ({ manager: null, error: 'openclaw exited with code 1', updatedAt: 1 })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      automations: {
        retainExternalScopes: async () => undefined,
        listExternalManagerForOwner: async (request: { refresh?: boolean }) => {
          if (cached && !request.refresh) {
            return cached
          }
          const next = await probe()
          cached = next
          return next
        }
      }
    }
  })
})

const recovered = async (): Promise<Entry> => ({ manager: null, error: null, updatedAt: 2 })

describe('useScopedExternalAutomations retry', () => {
  it('probes a failed scope afresh instead of replaying the cached failure', async () => {
    const { result } = renderHook(() => useScopedExternalAutomations({ scopeEntries: entries }))
    await act(() => result.current.reload())
    expect(result.current.failures).toHaveLength(1)

    probe = recovered
    await act(() => result.current.reload())
    expect(result.current.failures).toHaveLength(1)

    await act(() => result.current.reload({ refreshScopeKeys: [scopeKey] }))
    expect(result.current.failures).toHaveLength(0)
  })

  it('keeps a plain reload that overtakes a running retry from reading the stale failure', async () => {
    const { result } = renderHook(() => useScopedExternalAutomations({ scopeEntries: entries }))
    await act(() => result.current.reload())
    expect(result.current.failures).toHaveLength(1)

    const releases: (() => void)[] = []
    probe = () =>
      new Promise<Entry>((resolve) => {
        releases.push(() => resolve({ manager: null, error: null, updatedAt: 2 }))
      })
    let retry!: Promise<void>
    let overtaking!: Promise<void>
    act(() => {
      retry = result.current.reload({ refreshScopeKeys: [scopeKey] })
      overtaking = result.current.reload()
    })
    await act(async () => {
      releases.forEach((release) => release())
      await Promise.all([retry, overtaking])
    })
    expect(result.current.failures).toHaveLength(0)
  })
})
