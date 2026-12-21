// Traces and costs from Claude Code OTLP/JSON exports, parsed by the shared OTel parser.
import { FIXTURE_OTEL_EXPORT } from './quibo-insights-fixture.mjs'
import { parseClaudeCodeOtel, readOtelExportDir, summarizeCosts } from './quibo-insights.mjs'
import { sampleMode } from './sample-mode.mjs'

// Keeps the reply within the panel's size limit.
const TRACE_LIMIT = 100

export function registerInsights(orca) {
  orca.panels.handle('insights', async () => {
    const sample = await sampleMode(orca)
    const dir = String((await orca.settings.get('otelExportDir')) ?? '').trim()
    let parsed = sample ? parseClaudeCodeOtel(FIXTURE_OTEL_EXPORT) : { traces: [], costEvents: [] }
    let error = null
    if (!sample && dir) {
      try {
        parsed = await readOtelExportDir(dir)
      } catch {
        error = 'Cannot read the OTel export folder'
      }
    }
    const { byModel, bySession, byDay, ...totals } = summarizeCosts(parsed.costEvents)
    return {
      sample,
      configured: sample || dir !== '',
      error,
      traces: parsed.traces.slice(0, TRACE_LIMIT).map(({ spans: _spans, ...trace }) => trace),
      totals,
      byDay,
      byModel,
      bySession
    }
  })
}
