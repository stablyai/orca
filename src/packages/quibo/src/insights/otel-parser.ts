export type OtlpAnyValue = {
  stringValue?: string
  intValue?: string | number
  doubleValue?: number
  boolValue?: boolean
}
export type OtlpKeyValue = { key: string; value?: OtlpAnyValue }

export type InsightsSpan = {
  traceId: string
  spanId: string
  parentSpanId: string | null
  name: string
  startMs: number
  durationMs: number
  status: 'ok' | 'error'
  attributes: Record<string, string | number | boolean>
}

export type InsightsTrace = {
  traceId: string
  sessionId: string | null
  rootName: string
  startMs: number
  durationMs: number
  status: 'ok' | 'error'
  spanCount: number
  toolCalls: number
  llmCalls: number
  spans: InsightsSpan[]
}

export type CostEvent = {
  timestampMs: number
  sessionId: string
  model: string
  costUsd: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
}

export type CostBucket = {
  key: string
  costUsd: number
  requests: number
  inputTokens: number
  outputTokens: number
}

export type CostSummary = {
  totalUsd: number
  requests: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  byModel: CostBucket[]
  bySession: CostBucket[]
  byDay: CostBucket[]
}

export type ParsedOtelExport = { traces: InsightsTrace[]; costEvents: CostEvent[] }

type Attrs = Record<string, string | number | boolean>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function readAttrs(raw: unknown): Attrs {
  const out: Attrs = {}
  for (const item of asArray(raw)) {
    if (!isRecord(item) || typeof item.key !== 'string' || !isRecord(item.value)) {
      continue
    }
    const v = item.value as OtlpAnyValue
    if (typeof v.stringValue === 'string') {
      out[item.key] = v.stringValue
    } else if (v.intValue !== undefined) {
      const n = Number(v.intValue)
      if (Number.isFinite(n)) {
        out[item.key] = n
      }
    } else if (typeof v.doubleValue === 'number') {
      out[item.key] = v.doubleValue
    } else if (typeof v.boolValue === 'boolean') {
      out[item.key] = v.boolValue
    }
  }
  return out
}

// OTLP/JSON encodes 64-bit nanosecond timestamps as decimal strings.
function nanosToMs(value: unknown): number {
  const n = typeof value === 'string' || typeof value === 'number' ? Number(value) : Number.NaN
  return Number.isFinite(n) ? n / 1e6 : 0
}

function num(attrs: Attrs, key: string): number {
  const v = attrs[key]
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : 0
  return Number.isFinite(n) ? n : 0
}

function str(attrs: Attrs, key: string): string | null {
  const v = attrs[key]
  return typeof v === 'string' && v ? v : null
}

function parseSpans(doc: Record<string, unknown>): InsightsSpan[] {
  const spans: InsightsSpan[] = []
  for (const rs of asArray(doc.resourceSpans)) {
    for (const ss of asArray(isRecord(rs) ? rs.scopeSpans : [])) {
      for (const raw of asArray(isRecord(ss) ? ss.spans : [])) {
        if (!isRecord(raw) || typeof raw.traceId !== 'string' || typeof raw.spanId !== 'string') {
          continue
        }
        const startMs = nanosToMs(raw.startTimeUnixNano)
        const endMs = nanosToMs(raw.endTimeUnixNano)
        const statusCode = isRecord(raw.status) ? raw.status.code : undefined
        spans.push({
          traceId: raw.traceId,
          spanId: raw.spanId,
          parentSpanId:
            typeof raw.parentSpanId === 'string' && raw.parentSpanId ? raw.parentSpanId : null,
          name: typeof raw.name === 'string' ? raw.name : 'unnamed',
          startMs,
          durationMs: Math.max(0, endMs - startMs),
          status: statusCode === 2 || statusCode === 'STATUS_CODE_ERROR' ? 'error' : 'ok',
          attributes: readAttrs(raw.attributes)
        })
      }
    }
  }
  return spans
}

function groupTraces(spans: InsightsSpan[]): InsightsTrace[] {
  const byTrace = new Map<string, InsightsSpan[]>()
  for (const span of spans) {
    const list = byTrace.get(span.traceId) ?? []
    list.push(span)
    byTrace.set(span.traceId, list)
  }
  const traces: InsightsTrace[] = []
  for (const [traceId, list] of byTrace) {
    list.sort((a, b) => a.startMs - b.startMs)
    const ids = new Set(list.map((s) => s.spanId))
    const root = list.find((s) => !s.parentSpanId || !ids.has(s.parentSpanId)) ?? list[0]
    const start = Math.min(...list.map((s) => s.startMs))
    const end = Math.max(...list.map((s) => s.startMs + s.durationMs))
    traces.push({
      traceId,
      sessionId: str(root.attributes, 'session.id'),
      rootName: root.name,
      startMs: start,
      durationMs: end - start,
      status: list.some((s) => s.status === 'error') ? 'error' : 'ok',
      spanCount: list.length,
      toolCalls: list.filter((s) => s.name.includes('tool')).length,
      llmCalls: list.filter((s) => s.name.includes('llm_request')).length,
      spans: list
    })
  }
  return traces.sort((a, b) => b.startMs - a.startMs)
}

function parseCostEvents(doc: Record<string, unknown>): CostEvent[] {
  const events: CostEvent[] = []
  for (const rl of asArray(doc.resourceLogs)) {
    for (const sl of asArray(isRecord(rl) ? rl.scopeLogs : [])) {
      for (const rec of asArray(isRecord(sl) ? sl.logRecords : [])) {
        if (!isRecord(rec)) {
          continue
        }
        const attrs = readAttrs(rec.attributes)
        const name = str(attrs, 'event.name')
        if (name !== 'api_request' && name !== 'claude_code.api_request') {
          continue
        }
        events.push({
          timestampMs: nanosToMs(rec.timeUnixNano),
          sessionId: str(attrs, 'session.id') ?? 'unknown',
          model: str(attrs, 'model') ?? 'unknown',
          costUsd: num(attrs, 'cost_usd'),
          inputTokens: num(attrs, 'input_tokens'),
          outputTokens: num(attrs, 'output_tokens'),
          cacheReadTokens: num(attrs, 'cache_read_tokens'),
          cacheCreationTokens: num(attrs, 'cache_creation_tokens')
        })
      }
    }
  }
  return events.sort((a, b) => a.timestampMs - b.timestampMs)
}

/** Parses one OTLP/JSON export from Claude Code: spans become traces, api_request log events become cost events. */
export function parseClaudeCodeOtel(input: string | unknown): ParsedOtelExport {
  let doc: unknown = input
  if (typeof input === 'string') {
    try {
      doc = JSON.parse(input)
    } catch {
      return { traces: [], costEvents: [] }
    }
  }
  return parseClaudeCodeOtelDocs([doc])
}

/** Parses a JSONL text where each line is one OTLP/JSON export; unparsable lines are skipped. */
export function parseClaudeCodeOtelJsonl(text: string): ParsedOtelExport {
  const docs: unknown[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) {
      continue
    }
    try {
      docs.push(JSON.parse(line))
    } catch {
      continue
    }
  }
  return parseClaudeCodeOtelDocs(docs)
}

function parseClaudeCodeOtelDocs(docs: unknown[]): ParsedOtelExport {
  const spans: InsightsSpan[] = []
  const costEvents: CostEvent[] = []
  for (const doc of docs) {
    if (!isRecord(doc)) {
      continue
    }
    spans.push(...parseSpans(doc))
    costEvents.push(...parseCostEvents(doc))
  }
  return {
    traces: groupTraces(spans),
    costEvents: costEvents.sort((a, b) => a.timestampMs - b.timestampMs)
  }
}

function bucketize(events: CostEvent[], keyOf: (e: CostEvent) => string): CostBucket[] {
  const map = new Map<string, CostBucket>()
  for (const e of events) {
    const key = keyOf(e)
    const b = map.get(key) ?? { key, costUsd: 0, requests: 0, inputTokens: 0, outputTokens: 0 }
    b.costUsd += e.costUsd
    b.requests += 1
    b.inputTokens += e.inputTokens
    b.outputTokens += e.outputTokens
    map.set(key, b)
  }
  return [...map.values()]
}

export function summarizeCosts(events: CostEvent[]): CostSummary {
  const byCost = (a: CostBucket, b: CostBucket): number => b.costUsd - a.costUsd
  return {
    totalUsd: events.reduce((s, e) => s + e.costUsd, 0),
    requests: events.length,
    inputTokens: events.reduce((s, e) => s + e.inputTokens, 0),
    outputTokens: events.reduce((s, e) => s + e.outputTokens, 0),
    cacheReadTokens: events.reduce((s, e) => s + e.cacheReadTokens, 0),
    byModel: bucketize(events, (e) => e.model).sort(byCost),
    bySession: bucketize(events, (e) => e.sessionId).sort(byCost),
    byDay: bucketize(events, (e) => new Date(e.timestampMs).toISOString().slice(0, 10)).sort(
      (a, b) => a.key.localeCompare(b.key)
    )
  }
}
