// Traces and costs from a Claude Code OTLP/JSON export, parsed by the shared OTel parser.
import { readFile } from 'node:fs/promises'
import { FIXTURE_OTEL_EXPORT } from './quibo-insights-fixture.mjs'
import { parseClaudeCodeOtel, summarizeCosts } from './quibo-insights.mjs'
import { sampleMode } from './sample-mode.mjs'

// Keeps the reply within the panel's size limit.
const TRACE_LIMIT = 100

export function registerInsights(orca) {
  orca.panels.handle('insights', async () => {
    const sample = await sampleMode(orca)
    const file = String((await orca.settings.get('otelExportPath')) ?? '').trim()
    let source = sample ? FIXTURE_OTEL_EXPORT : ''
    let error = null
    if (!sample && file) {
      try {
        source = await readFile(file, 'utf8')
      } catch {
        error = 'Cannot read the OTel export file'
      }
    }
    const { traces, costEvents } = parseClaudeCodeOtel(source)
    const { byModel, bySession, byDay, ...totals } = summarizeCosts(costEvents)
    return {
      sample,
      configured: sample || file !== '',
      error,
      traces: traces.slice(0, TRACE_LIMIT).map(({ spans: _spans, ...trace }) => trace),
      totals,
      byDay,
      byModel,
      bySession
    }
  })
}
