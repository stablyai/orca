import { describe, expect, it } from 'vitest'
import {
  decodeCatalogRowJson,
  encodeCatalogRowJson,
  needsCatalogRowCompression,
  parseCatalogEntry
} from './agent-model-catalog-row-codec'
import { AgentModelCatalogInternPool } from './agent-model-catalog-intern'

describe('agent-model-catalog-row-codec', () => {
  it('keeps the mark of a family whose levels are separate model ids', () => {
    const efforts = [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' }
    ]
    const live = {
      origin: 'live-session',
      at: 1,
      models: [
        { id: 'acme-9', label: 'Acme 9', isDefault: false, efforts, levelVariants: true },
        { id: 'gemini-4-neon', label: 'Gemini 4 Neon', isDefault: false, efforts }
      ]
    }
    const entry = parseCatalogEntry(
      { agent: 'antigravity', fingerprint: 'fp-1', live },
      new AgentModelCatalogInternPool()
    )
    expect(entry?.models.map((model) => model.levelVariants)).toEqual([true, undefined])
  })

  it('round-trips large JSON rows compressed with zstd and passes through legacy plain JSON', async () => {
    const models = Array.from({ length: 80 }, (_, index) => ({
      id: `provider/model-${index}`,
      label: `Provider Model ${index}`,
      isDefault: index === 0,
      efforts: [
        { value: 'low', label: 'Low' },
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' }
      ]
    }))
    const raw = JSON.stringify({ agent: 'opencode', fingerprint: 'fp-1', discovered: { models } })

    expect(needsCatalogRowCompression(raw)).toBe(true)
    const encoded = await encodeCatalogRowJson(raw)
    expect(encoded.startsWith('z1:')).toBe(true)
    expect(encoded.length).toBeLessThan(raw.length / 4)
    expect(needsCatalogRowCompression(encoded)).toBe(false)
    expect(await decodeCatalogRowJson(encoded)).toBe(raw)
    expect(await decodeCatalogRowJson(raw)).toBe(raw)
  })

  it('leaves small rows uncompressed', async () => {
    const small = JSON.stringify({ agent: 'devin', fingerprint: 'fp-2', discovered: null })
    expect(needsCatalogRowCompression(small)).toBe(false)
    expect(await encodeCatalogRowJson(small)).toBe(small)
  })

  it('compresses multi-MiB rows and reads them back', async () => {
    const raw = catalogJsonOfSize(5 * 1024 * 1024)
    const encoded = await encodeCatalogRowJson(raw)
    expect(encoded.startsWith('z1:')).toBe(true)
    expect(await decodeCatalogRowJson(encoded)).toBe(raw)
  })

  it('keeps rows above the decode limit readable without queueing a rewrite on load', async () => {
    const raw = catalogJsonOfSize(65 * 1024 * 1024)
    const encoded = await encodeCatalogRowJson(raw)
    expect(encoded).toBe(raw)
    expect(await decodeCatalogRowJson(encoded)).toBe(raw)
    expect(needsCatalogRowCompression(encoded)).toBe(false)
  })
})

function catalogJsonOfSize(bytes: number): string {
  return JSON.stringify({
    agent: 'opencode',
    fingerprint: 'fp-3',
    discovered: { models: [{ id: 'provider/model', label: 'x'.repeat(bytes) }] }
  })
}
