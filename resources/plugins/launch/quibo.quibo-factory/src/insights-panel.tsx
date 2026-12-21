import { atom, Badge, Button, Heading, plugin, read, Row, set, Stack, Tab, Table, Tabs, Text } from 'orca'
import type { Insights, InsightsBucket, InsightsTrace } from './insights-protocol'
import { isInsights } from './plugin-reply'
import { SampleNotice } from './sample-notice'

const insights = atom<Insights | null>(null)
const tab = atom('traces')
const note = atom('')
let loading = false

async function load(): Promise<void> {
  if (loading) {
    return
  }
  loading = true
  try {
    const reply = await plugin.request('insights', null)
    if (!isInsights(reply)) {
      throw new Error('The plugin worker did not answer')
    }
    set(insights, reply)
    set(note, '')
  } catch {
    set(note, 'The plugin worker did not answer')
  } finally {
    loading = false
  }
}

export function setup(): void {
  void load()
}

const count = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
const usd = (n: number): string => `$${n.toFixed(2)}`
const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

const TRACE_COLUMNS = [
  { key: 'trace', label: 'Trace', minWidth: 'md' as const },
  { key: 'session', label: 'Session', hideBelow: 'md' as const },
  { key: 'date', label: 'Date', hideBelow: 'md' as const },
  { key: 'duration', label: 'Duration' },
  { key: 'llm', label: 'LLM', hideBelow: 'md' as const },
  { key: 'tools', label: 'Tools', hideBelow: 'md' as const },
  { key: 'status', label: 'Status' }
]

function traceRow(t: InsightsTrace) {
  return {
    key: t.traceId,
    cells: {
      trace: t.traceId,
      session: t.sessionId ?? '-',
      date: day(t.startMs),
      duration: `${(t.durationMs / 1000).toFixed(1)}s`,
      llm: String(t.llmCalls),
      tools: String(t.toolCalls),
      status: t.status
    }
  }
}

const COST_COLUMNS = [
  { key: 'name', label: 'Name', minWidth: 'md' as const },
  { key: 'requests', label: 'Requests', hideBelow: 'md' as const },
  { key: 'input', label: 'Input', hideBelow: 'md' as const },
  { key: 'output', label: 'Output', hideBelow: 'md' as const },
  { key: 'usd', label: 'USD' }
]

function costRow(b: InsightsBucket) {
  return {
    key: b.key,
    cells: {
      name: b.key,
      requests: String(b.requests),
      input: count.format(b.inputTokens),
      output: count.format(b.outputTokens),
      usd: usd(b.costUsd)
    }
  }
}

function Costs({ data }: { data: Insights }) {
  const { totals } = data
  return (
    <Stack gap="md">
      <Row wrap gap="xs">
        <Badge>{`Total ${usd(totals.totalUsd)}`}</Badge>
        <Badge>{`${totals.requests} requests`}</Badge>
        <Badge>{`${count.format(totals.inputTokens)} in`}</Badge>
        <Badge>{`${count.format(totals.outputTokens)} out`}</Badge>
      </Row>
      <Text muted>By day</Text>
      <Table label="Cost by day" columns={COST_COLUMNS} rows={data.byDay.map(costRow)} emptyText="No cost data" />
      <Text muted>By model</Text>
      <Table label="Cost by model" columns={COST_COLUMNS} rows={data.byModel.map(costRow)} emptyText="No cost data" />
      <Text muted>By session</Text>
      <Table
        label="Cost by session"
        columns={COST_COLUMNS}
        rows={data.bySession.map(costRow)}
        emptyText="No cost data"
      />
    </Stack>
  )
}

export default function Panel() {
  const data = read(insights)
  const unconfigured = data !== null && !data.configured
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Insights</Heading>
        <Button variant="ghost" onPress={() => void load()}>
          Refresh
        </Button>
      </Row>
      <SampleNotice sample={data?.sample} error={unconfigured ? 'unconfigured' : data?.error} reload={load} />
      {read(note) ? <Text muted>{read(note)}</Text> : null}
      {!data && !read(note) ? <Text muted>Loading insights…</Text> : null}
      {data?.error ? <Text tone="warning">{data.error}</Text> : null}
      {unconfigured ? (
        <Text muted>Set the OTel export file in the plugin settings to see traces and costs.</Text>
      ) : null}
      {data && !unconfigured ? (
        <Tabs label="Insights" value={read(tab)} onChange={(value) => set(tab, value)}>
          <Tab value="traces" label="Traces">
            <Table
              label="Traces"
              columns={TRACE_COLUMNS}
              rows={data.traces.map(traceRow)}
              emptyText="No traces found"
            />
          </Tab>
          <Tab value="costs" label="Costs">
            <Costs data={data} />
          </Tab>
        </Tabs>
      ) : null}
    </Stack>
  )
}
