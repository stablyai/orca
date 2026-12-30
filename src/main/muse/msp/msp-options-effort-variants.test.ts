import { describe, expect, it, vi } from 'vitest'
import { mapMuseModelCatalogEntry, parseMuseModelCatalog } from './msp-options'
import { initializeAndOpenMuseSession } from './msp-session-lifecycle'
import { createFakeMuseHarness, stubMspConnection } from './muse-msp-test-harness'

describe('Muse model catalog tolerance', () => {
  it('accepts `tier` where `effort` is expected so one bad variant does not sink model/list', () => {
    const raw = {
      models: [
        {
          modelId: 'muse-spark-1.2',
          displayLabel: 'Muse Spark',
          variants: ['minimal', 'low', 'medium', 'high', 'xhigh'],
          reasoningEffortVariants: [
            { tier: 'xhigh', description: 'Use this for deepest analysis and complex fixes.' }
          ],
          defaultReasoningEffort: 'high'
        }
      ]
    }
    const { entries } = parseMuseModelCatalog(raw)
    expect(entries).toHaveLength(1)
    expect(entries[0]!.reasoningEffortVariants).toEqual([
      { effort: 'xhigh', description: 'Use this for deepest analysis and complex fixes.' }
    ])
  })

  it.each([{ description: 'x' }, { effort: null }])(
    'keeps every model when one has the unreadable variant %j',
    (variant) => {
      const { models } = parseMuseModelCatalog({
        models: [
          { modelId: 'muse-opus', displayLabel: 'Muse Opus' },
          {
            modelId: 'muse-spark-1.2',
            displayLabel: 'Muse Spark',
            variants: ['low', 'high'],
            reasoningEffortVariants: [variant]
          }
        ]
      })
      expect(models.map((model) => model.id)).toEqual(['muse-opus', 'muse-spark-1.2'])
      expect(models[1]!.efforts.map((effort) => effort.value)).toEqual(['low', 'high'])
    }
  )

  it('opens the chat when the model list cannot be read', async () => {
    const opened = await initializeAndOpenMuseSession({
      connection: stubMspConnection({
        request: vi.fn().mockResolvedValue({ models: [{ modelId: 'muse-opus' }] }),
        command: vi.fn().mockResolvedValue({
          commandId: 'c1',
          result: { session: { sessionId: 'muse-s1' }, viewCursor: 'cur-1' }
        })
      }),
      launch: createFakeMuseHarness('core').launch,
      signal: AbortSignal.timeout(5_000)
    })
    expect(opened.session.sessionId).toBe('muse-s1')
    expect(opened.catalog).toBeNull()
  })

  it('merges plain `variants` into described reasoningEffortVariants', () => {
    const entry = mapMuseModelCatalogEntry({
      modelId: 'muse-spark-1.2',
      displayLabel: 'Muse Spark',
      variants: ['minimal', 'low', 'medium', 'high', 'xhigh'],
      reasoningEffortVariants: [{ effort: 'xhigh', description: 'Deepest analysis.' }]
    })
    expect(entry.efforts.map((e) => e.value)).toEqual(['minimal', 'low', 'medium', 'high', 'xhigh'])
    expect(entry.efforts.find((e) => e.value === 'xhigh')?.description).toBe('Deepest analysis.')
    expect(entry.defaultEffort).toBeUndefined()
  })

  it('still maps a fully described catalog without duplicates', () => {
    const entry = mapMuseModelCatalogEntry({
      modelId: 'muse-opus',
      displayLabel: 'Muse Opus',
      defaultReasoningEffort: 'medium',
      variants: ['low', 'medium', 'high'],
      reasoningEffortVariants: [
        { effort: 'low', description: 'Fast' },
        { effort: 'medium', description: 'Balanced' },
        { effort: 'high', description: 'Deep' }
      ]
    })
    expect(entry.efforts.map((e) => e.value)).toEqual(['low', 'medium', 'high'])
    expect(entry.defaultEffort).toBe('medium')
  })
})
