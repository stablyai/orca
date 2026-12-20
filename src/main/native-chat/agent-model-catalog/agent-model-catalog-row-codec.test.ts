import { describe, expect, it } from 'vitest'
import { AgentModelCatalogInternPool } from './agent-model-catalog-intern'
import {
  catalogRow,
  decodeCatalogRowJson,
  encodeCatalogRowJson,
  needsCatalogRowCompression,
  parseCatalogEntry
} from './agent-model-catalog-row-codec'

describe('agent-model-catalog-row-codec', () => {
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

  it('keeps the marker of a model whose levels are separate model ids', () => {
    const efforts = [{ value: 'low', label: 'Low' }]
    const entry = parseCatalogEntry(
      {
        agent: 'antigravity',
        fingerprint: 'fp-4',
        discovered: {
          origin: 'probe',
          at: 1,
          models: [
            { id: 'gateway/custom', label: 'Custom', efforts, levelVariants: true },
            { id: 'gemini-4-neon', label: 'Neon', efforts }
          ]
        }
      },
      new AgentModelCatalogInternPool()
    )
    expect(entry?.models.map((model) => model.levelVariants)).toEqual([true, undefined])
    expect(JSON.parse(catalogRow(entry!).json).discovered.models[0].levelVariants).toBe(true)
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

  it('drops invalid OpenCode agent IDs while keeping valid choices and fallback label', () => {
    const longMode = `opencode:${'a'.repeat(504)}`
    const entry = parseCatalogEntry(
      {
        agent: 'opencode',
        fingerprint: 'fp-5',
        discovered: {
          origin: 'probe',
          at: 1,
          models: [{ id: 'provider/model', label: 'Model', efforts: [] }],
          openCodeAgents: {
            currentValue: longMode,
            currentLabel: 'Long Agent',
            choices: [
              { value: longMode, label: 'Long Agent' },
              { value: 'opencode:', label: 'Empty' },
              { value: 'default', label: 'Build' },
              { value: 'opencode:reviewer', label: 'Reviewer' }
            ]
          }
        }
      },
      new AgentModelCatalogInternPool()
    )
    expect(entry?.discovered?.openCodeAgents).toEqual({
      currentLabel: 'Long Agent',
      choices: [
        { value: 'default', label: 'Build' },
        { value: 'opencode:reviewer', label: 'Reviewer' }
      ]
    })
  })
})

function catalogJsonOfSize(bytes: number): string {
  return JSON.stringify({
    agent: 'opencode',
    fingerprint: 'fp-3',
    discovered: { models: [{ id: 'provider/model', label: 'x'.repeat(bytes) }] }
  })
}
