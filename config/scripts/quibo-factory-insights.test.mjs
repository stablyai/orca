import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { registerInsights } from '../../resources/plugins/launch/quibo.quibo-factory/worker/insights.mjs'

function setup(settings) {
  const handlers = {}
  const orca = {
    panels: { handle: (name, handler) => (handlers[name] = handler) },
    settings: { get: async (key) => settings[key] }
  }
  registerInsights(orca)
  return () => handlers.insights(null)
}

describe('quibo-factory insights panel data', () => {
  let dir
  let savedFixtureMode

  beforeEach(async () => {
    savedFixtureMode = process.env.QUIBO_FIXTURE_MODE
    delete process.env.QUIBO_FIXTURE_MODE
    dir = await mkdtemp(join(tmpdir(), 'quibo-insights-'))
  })

  afterEach(async () => {
    if (savedFixtureMode === undefined) {
      delete process.env.QUIBO_FIXTURE_MODE
    } else {
      process.env.QUIBO_FIXTURE_MODE = savedFixtureMode
    }
    await rm(dir, { recursive: true, force: true })
  })

  it('serves the sample traces and costs when sample data is on', async () => {
    const load = setup({ sampleData: true, otelExportDir: '' })
    const data = await load()

    expect(data).toMatchObject({ sample: true, configured: true, error: null })
    expect(data.traces).toHaveLength(3)
    expect(data.byModel.map((bucket) => bucket.key)).toEqual([
      'claude-opus-5',
      'claude-sonnet-5-5',
      'claude-haiku-5'
    ])
    expect(data.bySession).toHaveLength(3)
    expect(data.byDay).toHaveLength(3)
    expect(data.totals.requests).toBe(7)
    expect(data.totals.totalUsd).toBeCloseTo(7.04, 2)
  })

  it('reports an unconfigured panel without throwing when no export file is set', async () => {
    const load = setup({ sampleData: false, otelExportDir: '   ' })
    const data = await load()

    expect(data).toMatchObject({
      sample: false,
      configured: false,
      error: null,
      traces: [],
      byDay: []
    })
    expect(data.totals.requests).toBe(0)
  })

  it('returns empty traces and costs for an OTel export with no spans', async () => {
    await writeFile(join(dir, 'empty.jsonl'), JSON.stringify({ resourceSpans: [] }))
    const data = await setup({ sampleData: false, otelExportDir: dir })()

    expect(data).toMatchObject({
      sample: false,
      configured: true,
      error: null,
      traces: [],
      byModel: [],
      bySession: []
    })
    expect(data.totals).toMatchObject({ totalUsd: 0, requests: 0, inputTokens: 0, outputTokens: 0 })
  })

  it('returns empty data for an export file that is not JSON', async () => {
    await writeFile(join(dir, 'broken.jsonl'), 'not json at all')
    const data = await setup({ sampleData: false, otelExportDir: dir })()

    expect(data).toMatchObject({ configured: true, error: null, traces: [], byDay: [] })
    expect(data.totals.requests).toBe(0)
  })

  it('reports an export path that is not a folder as an error instead of throwing', async () => {
    const file = join(dir, 'not-a-folder.jsonl')
    await writeFile(file, '')
    const data = await setup({ sampleData: false, otelExportDir: file })()

    expect(data).toMatchObject({
      configured: true,
      error: 'Cannot read the OTel export folder',
      traces: []
    })
  })
})
