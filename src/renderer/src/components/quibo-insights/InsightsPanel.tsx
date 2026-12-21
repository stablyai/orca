import React, { useMemo, useState } from 'react'
import { cn } from '@/lib/class-names'
import { Badge } from '@/components/ui/badge'
import {
  summarizeCosts,
  type CostBucket,
  type CostEvent,
  type InsightsTrace
} from '../../../../packages/quibo/src/insights/otel-parser'
import {
  failureSignalsFromTicketEvents,
  failureSignalsFromTraces,
  groupFailures,
  type FailureGroup,
  type TicketHistoryEvent
} from '../../../../packages/quibo/src/insights/failure-groups'

type InsightsTab = 'traces' | 'costs' | 'issues'

const usd = (n: number): string => `$${n.toFixed(2)}`
const tokens = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`
const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

function Stat({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg border border-border/50 bg-card px-3 py-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-lg font-semibold tabular-nums">{value}</span>
    </div>
  )
}

function TracesView({ traces }: { traces: InsightsTrace[] }): React.JSX.Element {
  if (traces.length === 0) {
    return <p className="p-6 text-sm text-muted-foreground">No traces received yet.</p>
  }
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-border/50 text-left text-xs text-muted-foreground">
          <th className="px-3 py-2 font-medium">Trace</th>
          <th className="px-3 py-2 font-medium">Session</th>
          <th className="px-3 py-2 font-medium">Date</th>
          <th className="px-3 py-2 text-right font-medium">Duration</th>
          <th className="px-3 py-2 text-right font-medium">LLM</th>
          <th className="px-3 py-2 text-right font-medium">Tools</th>
          <th className="px-3 py-2 font-medium">Status</th>
        </tr>
      </thead>
      <tbody>
        {traces.map((t) => (
          <tr key={t.traceId} className="border-b border-border/30 hover:bg-accent/50">
            <td className="px-3 py-2 font-mono text-xs">{t.traceId}</td>
            <td className="px-3 py-2 font-mono text-xs">{t.sessionId ?? '-'}</td>
            <td className="px-3 py-2 tabular-nums text-muted-foreground">{day(t.startMs)}</td>
            <td className="px-3 py-2 text-right tabular-nums">{seconds(t.durationMs)}</td>
            <td className="px-3 py-2 text-right tabular-nums">{t.llmCalls}</td>
            <td className="px-3 py-2 text-right tabular-nums">{t.toolCalls}</td>
            <td className="px-3 py-2">
              <Badge variant={t.status === 'error' ? 'destructive' : 'secondary'}>{t.status}</Badge>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function IssuesView({ groups }: { groups: FailureGroup[] }): React.JSX.Element {
  if (groups.length === 0) {
    return <p className="p-6 text-sm text-muted-foreground">No failures recorded yet.</p>
  }
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-border/50 text-left text-xs text-muted-foreground">
          <th className="px-3 py-2 font-medium">Reason</th>
          <th className="px-3 py-2 text-right font-medium">Count</th>
          <th className="px-3 py-2 font-medium">Tickets</th>
          <th className="px-3 py-2 text-right font-medium">Traces</th>
          <th className="px-3 py-2 font-medium">Last seen</th>
        </tr>
      </thead>
      <tbody>
        {groups.map((g) => (
          <tr key={g.key} className="border-b border-border/30 hover:bg-accent/50">
            <td className="max-w-xs truncate px-3 py-2 text-xs" title={g.label}>
              {g.label}
            </td>
            <td className="px-3 py-2 text-right tabular-nums">{g.count}</td>
            <td className="px-3 py-2 font-mono text-xs">{g.ticketIds.join(', ') || '-'}</td>
            <td className="px-3 py-2 text-right tabular-nums">{g.traceIds.length}</td>
            <td className="px-3 py-2 tabular-nums text-muted-foreground">
              {g.lastSeenMs ? day(g.lastSeenMs) : '-'}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function BucketTable({ title, rows }: { title: string; rows: CostBucket[] }): React.JSX.Element {
  const max = Math.max(...rows.map((r) => r.costUsd), 0.0001)
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{title}</h3>
      <div className="flex flex-col gap-1">
        {rows.map((r) => (
          <div key={r.key} className="grid grid-cols-[1fr_auto] items-center gap-3 text-sm">
            <div className="flex flex-col gap-1">
              <div className="flex justify-between gap-2">
                <span className="truncate font-mono text-xs">{r.key}</span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {r.requests} req · {tokens(r.inputTokens)} in / {tokens(r.outputTokens)} out
                </span>
              </div>
              <div className="h-1 rounded-full bg-muted">
                <div
                  className="h-1 rounded-full bg-foreground/60"
                  style={{ width: `${(r.costUsd / max) * 100}%` }}
                />
              </div>
            </div>
            <span className="w-14 text-right tabular-nums">{usd(r.costUsd)}</span>
          </div>
        ))}
      </div>
    </section>
  )
}

function CostsView({ events }: { events: CostEvent[] }): React.JSX.Element {
  const summary = useMemo(() => summarizeCosts(events), [events])
  if (events.length === 0) {
    return <p className="p-6 text-sm text-muted-foreground">No cost data received yet.</p>
  }
  return (
    <div className="flex flex-col gap-5 p-4">
      <div className="grid grid-cols-4 gap-3">
        <Stat label="Total spend" value={usd(summary.totalUsd)} />
        <Stat label="Requests" value={String(summary.requests)} />
        <Stat label="Input tokens" value={tokens(summary.inputTokens)} />
        <Stat label="Output tokens" value={tokens(summary.outputTokens)} />
      </div>
      <BucketTable title="By day" rows={summary.byDay} />
      <BucketTable title="By model" rows={summary.byModel} />
      <BucketTable title="By session" rows={summary.bySession} />
    </div>
  )
}

const NO_TICKET_EVENTS: TicketHistoryEvent[] = []

export function InsightsPanel({
  traces,
  costEvents,
  ticketEvents = NO_TICKET_EVENTS,
  initialTab = 'traces'
}: {
  traces: InsightsTrace[]
  costEvents: CostEvent[]
  ticketEvents?: TicketHistoryEvent[]
  initialTab?: InsightsTab
}): React.JSX.Element {
  const [tab, setTab] = useState<InsightsTab>(initialTab)
  const failureGroups = useMemo(
    () =>
      groupFailures([
        ...failureSignalsFromTicketEvents(ticketEvents),
        ...failureSignalsFromTraces(traces)
      ]),
    [traces, ticketEvents]
  )
  return (
    <div className="flex flex-col bg-background text-foreground">
      <div role="tablist" className="flex gap-1 border-b border-border/50 px-3 pt-2">
        {(['traces', 'costs', 'issues'] as const).map((id) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={cn(
              'rounded-t-md px-3 py-1.5 text-sm capitalize',
              tab === id
                ? 'border-b-2 border-foreground font-medium'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {id}
          </button>
        ))}
      </div>
      {tab === 'traces' && <TracesView traces={traces} />}
      {tab === 'costs' && <CostsView events={costEvents} />}
      {tab === 'issues' && <IssuesView groups={failureGroups} />}
    </div>
  )
}
