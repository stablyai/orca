import { describe, expect, it, vi } from 'vitest'

const { callStructuredAgentSession, readModelMenuCatalog, structuredAgentSessionHostSupports } =
  vi.hoisted(() => ({
    callStructuredAgentSession: vi.fn(),
    readModelMenuCatalog: vi.fn(),
    structuredAgentSessionHostSupports: vi.fn(async () => true)
  }))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession
}))
vi.mock('@/runtime/native-chat/model-catalogs/model-menu-catalog-read', () => ({
  readModelMenuCatalog
}))
vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-support', () => ({
  structuredAgentSessionHostSupports
}))

import {
  agentPickerModelCatalogReads,
  readAgentPickerLaunchSupport
} from './agent-launch-picker-host-reads'

const TARGET = { kind: 'environment', environmentId: 'env-1' } as const

describe('readAgentPickerLaunchSupport', () => {
  it('returns an empty settled structured choice when createSupport succeeds without seedOptions', async () => {
    callStructuredAgentSession.mockResolvedValueOnce({ supported: true })

    await expect(readAgentPickerLaunchSupport(TARGET, 'id:wt-1', 'pi')).resolves.toEqual({
      options: {}
    })
  })

  it('returns undefined when createSupport reports unsupported', async () => {
    callStructuredAgentSession.mockResolvedValueOnce({ supported: false, reason: 'agent' })

    await expect(readAgentPickerLaunchSupport(TARGET, 'id:wt-1', 'pi')).resolves.toBeUndefined()
  })

  it('preserves valid seedOptions returned by createSupport', async () => {
    callStructuredAgentSession.mockResolvedValueOnce({
      supported: true,
      seedOptions: { model: 'anthropic/claude-sonnet-4-5', effort: 'high' }
    })

    await expect(readAgentPickerLaunchSupport(TARGET, 'id:wt-1', 'pi')).resolves.toEqual({
      model: 'anthropic/claude-sonnet-4-5',
      options: { effort: 'high' }
    })
  })
})

describe('agentPickerModelCatalogReads', () => {
  it('routes antigravity through shared readModelMenuCatalog and refreshes it on invalidation', async () => {
    callStructuredAgentSession.mockClear()
    const expected = {
      origin: 'probe' as const,
      fetchedAt: 1,
      models: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', isDefault: true, efforts: [] }]
    }
    readModelMenuCatalog.mockResolvedValueOnce(expected)
    const reads = agentPickerModelCatalogReads({ target: TARGET, worktree: 'id:wt-1' })
    const controller = new AbortController()
    const entry = {
      agent: 'antigravity' as const,
      label: 'Antigravity',
      rows: [],
      surfaces: ['chat' as const],
      defaultSurface: 'chat' as const,
      terminal: { options: {} },
      structured: { options: {} },
      catalog: { origin: 'unknown' as const }
    }

    expect(reads.refreshOnInvalidation(entry)).toBe(true)
    await expect(reads.catalog(entry, false, controller.signal, true)).resolves.toEqual(expected)
    expect(readModelMenuCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        target: TARGET,
        worktree: 'id:wt-1',
        agent: 'antigravity',
        relist: true
      }),
      false,
      controller.signal
    )
    expect(callStructuredAgentSession).not.toHaveBeenCalled()
  })
})
