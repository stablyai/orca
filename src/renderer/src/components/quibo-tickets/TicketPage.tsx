import React, { useMemo, useState } from 'react'
import { cn } from '@/lib/class-names'
import { Badge } from '@/components/ui/badge'
import type {
  InsightsSpan,
  InsightsTrace
} from '../../../../packages/quibo/src/insights/otel-parser'

export type TicketTimelineEntry = { id: string; atMs: number; label: string }

export type TicketPageData = {
  id: string
  title: string
  status: string
  description: string
  sessionIds: string[]
  timeline: TicketTimelineEntry[]
}

export type TicketTab = 'overview' | 'timeline' | 'trace'

const TABS: { id: TicketTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'trace', label: 'Trace' }
]

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`
const stamp = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').slice(0, 16)

function Overview({ ticket }: { ticket: TicketPageData }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-3 p-4">
      <p className="text-sm">{ticket.description}</p>
      <div className="flex gap-2 text-xs text-muted-foreground">
        <span>Sessions</span>
        {ticket.sessionIds.map((id) => (
          <span key={id} className="font-mono">
            {id}
          </span>
        ))}
      </div>
    </div>
  )
}

function Timeline({ entries }: { entries: TicketTimelineEntry[] }): React.JSX.Element {
  if (entries.length === 0) {
    return <p className="p-6 text-sm text-muted-foreground">No activity yet.</p>
  }
  return (
    <ol className="flex flex-col gap-2 p-4">
      {entries.map((e) => (
        <li key={e.id} className="flex gap-3 text-sm">
          <span className="w-36 shrink-0 tabular-nums text-muted-foreground">{stamp(e.atMs)}</span>
          <span>{e.label}</span>
        </li>
      ))}
    </ol>
  )
}

function SpanRow({ span, trace }: { span: InsightsSpan; trace: InsightsTrace }): React.JSX.Element {
  const total = Math.max(trace.durationMs, 1)
  const left = ((span.startMs - trace.startMs) / total) * 100
  const width = Math.max((span.durationMs / total) * 100, 0.5)
  return (
    <div className="grid grid-cols-[14rem_1fr_4rem] items-center gap-3 text-xs">
      <span className="truncate font-mono">{span.name}</span>
      <div className="relative h-2 rounded-full bg-muted">
        <div
          className={cn(
            'absolute h-2 rounded-full',
            span.status === 'error' ? 'bg-destructive' : 'bg-foreground/60'
          )}
          style={{ left: `${left}%`, width: `${width}%` }}
        />
      </div>
      <span className="text-right tabular-nums text-muted-foreground">
        {seconds(span.durationMs)}
      </span>
    </div>
  )
}

function TraceView({ traces }: { traces: InsightsTrace[] }): React.JSX.Element {
  if (traces.length === 0) {
    return <p className="p-6 text-sm text-muted-foreground">No traces for this ticket yet.</p>
  }
  return (
    <div className="flex flex-col gap-5 p-4">
      {traces.map((t) => (
        <section key={t.traceId} className="flex flex-col gap-2">
          <div className="flex items-center gap-2 text-sm">
            <span className="font-mono text-xs">{t.traceId}</span>
            <span className="tabular-nums text-muted-foreground">{seconds(t.durationMs)}</span>
            <Badge variant={t.status === 'error' ? 'destructive' : 'secondary'}>{t.status}</Badge>
          </div>
          {t.spans.map((s) => (
            <SpanRow key={s.spanId} span={s} trace={t} />
          ))}
        </section>
      ))}
    </div>
  )
}

export function TicketPage({
  ticket,
  traces,
  initialTab = 'overview'
}: {
  ticket: TicketPageData
  traces: InsightsTrace[]
  initialTab?: TicketTab
}): React.JSX.Element {
  const [tab, setTab] = useState<TicketTab>(initialTab)
  const ticketTraces = useMemo(
    () => traces.filter((t) => t.sessionId !== null && ticket.sessionIds.includes(t.sessionId)),
    [traces, ticket.sessionIds]
  )
  return (
    <div className="flex flex-col bg-background text-foreground">
      <header className="flex items-center gap-2 px-4 pt-3">
        <span className="font-mono text-xs text-muted-foreground">{ticket.id}</span>
        <h2 className="text-base font-semibold">{ticket.title}</h2>
        <Badge variant="secondary">{ticket.status}</Badge>
      </header>
      <div role="tablist" className="flex gap-1 border-b border-border/50 px-3 pt-2">
        {TABS.map(({ id, label }) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={cn(
              'rounded-t-md px-3 py-1.5 text-sm',
              tab === id
                ? 'border-b-2 border-foreground font-medium'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'overview' ? <Overview ticket={ticket} /> : null}
      {tab === 'timeline' ? <Timeline entries={ticket.timeline} /> : null}
      {tab === 'trace' ? <TraceView traces={ticketTraces} /> : null}
    </div>
  )
}
