import { describe, expect, it } from 'vitest'
import { acpCatalogModelWindow, acpProtocolModelWindow } from './acp-model-window'

describe('acpProtocolModelWindow', () => {
  it.each([
    [{ contextWindow: 272000 }, 272000],
    [{ context_window: 272000 }, 272000],
    [{ contextLength: 272000 }, 272000],
    [{ totalContextTokens: 272000 }, 272000],
    [{ total_context_tokens: 272000 }, 272000]
  ])('reads the window an agent states in its metadata', (meta, expected) => {
    expect(acpProtocolModelWindow({ modelId: 'p/m', name: 'M', _meta: meta })).toBe(expected)
  })

  it.each([[{ max_context_window: 872000 }], [{ contextWindow: 0 }], [{ contextWindow: 'many' }]])(
    'states no window for metadata that carries none',
    (meta) => {
      expect(acpProtocolModelWindow({ modelId: 'p/m', name: 'M', _meta: meta })).toBeUndefined()
    }
  )

  it('states no window for a model that reports no metadata', () => {
    expect(acpProtocolModelWindow({ modelId: 'p/m', name: 'M' })).toBeUndefined()
    expect(acpProtocolModelWindow(undefined)).toBeUndefined()
  })
})

describe('acpCatalogModelWindow', () => {
  it('finds a model the catalog names as the agent lists it', () => {
    expect(
      acpCatalogModelWindow(
        new Map([['magpie/group/deep-think', 272000]]),
        'magpie/group/deep-think'
      )
    ).toBe(272000)
  })

  it('finds a model the catalog names without the provider the agent lists it under', () => {
    const catalog = new Map([['codex/gpt-6.2-sol', 512000]])
    expect(acpCatalogModelWindow(catalog, 'custom:magpie:codex/gpt-6.2-sol')).toBe(512000)
  })

  it('states no window for a model the catalog does not name', () => {
    expect(acpCatalogModelWindow(new Map([['p/m', 100]]), 'p/n')).toBeUndefined()
    expect(acpCatalogModelWindow(undefined, 'p/m')).toBeUndefined()
  })
})
