import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Heading,
  plugin,
  read,
  RelativeTime,
  Row,
  set,
  Stack,
  Text
} from 'orca'
import { OrgSwitcher, watchOrgSwitcher } from './org-switcher'
import { SessionFilterBar, useSessionMatcher } from './session-filter'
import { AuditLog, WorkerControls } from './worker-controls'
import type {
  Architect,
  ContextRow,
  IdleWorker,
  StaleSession,
  Worker,
  Workers,
  WorkerStatus
} from './workers-protocol'

const POLL_MS = 2000

const GROUPS = [
  { status: 'running', title: 'Running', tone: 'success' },
  { status: 'waiting', title: 'Waiting', tone: 'warning' },
  { status: 'error', title: 'Error', tone: 'danger' },
  { status: 'idle', title: 'Idle', tone: 'neutral' }
] as const satisfies readonly { status: WorkerStatus; title: string; tone: string }[]

const workers = atom<Workers | null>(null)
const here = atom<string | null>(null)
let loading = false
const focusError = atom<string | null>(null)
const compactResult = atom<{ paneId: string; text: string; failed: boolean } | null>(null)

async function load(): Promise<void> {
  // A slow host must not stack requests.
  if (loading) {
    return
  }
  loading = true
  try {
    set(workers, await plugin.request('workers', null))
  } catch {
    set(workers, {
      list: null,
      max: 0,
      architect: null,
      context: {},
      idle: [],
      stale: [],
      targets: {},
      paused: [],
      audit: [],
      error: 'The plugin worker did not answer'
    })
  } finally {
    loading = false
  }
}

// The confirmed snapshot: a worker that turns idle later is not closed by this click.
const confirming = atom<IdleWorker[] | null>(null)
const closing = atom(false)
const confirmingStale = atom<StaleSession[] | null>(null)
const staleReport = atom<{ text: string; failed: boolean } | null>(null)
const cleaning = atom(false)
const closeReport = atom<{ text: string; failed: boolean } | null>(null)

const duration = (ms: number) => {
  const minutes = Math.floor(ms / 60_000)
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

async function closeIdle(confirmed: IdleWorker[]): Promise<void> {
  set(confirming, null)
  set(closing, true)
  try {
    const targets = confirmed.map((worker) => worker.target)
    const { closed, skipped, error } = await plugin.request('closeIdle', targets)
    const kept = skipped.map((entry) => `${entry.name}: ${entry.reason}`)
    const text = error ?? [`Closed ${closed.length}`, ...kept].join(' · ')
    set(closeReport, { text, failed: error !== null || kept.length > 0 })
  } catch {
    set(closeReport, { text: 'The plugin worker did not answer', failed: true })
  }
  set(closing, false)
  await load()
}

async function closeStale(confirmed: StaleSession[]): Promise<void> {
  set(confirmingStale, null)
  set(cleaning, true)
  try {
    const targets = confirmed.map((session) => session.target)
    const { closed, skipped, error } = await plugin.request('closeStale', targets)
    const kept = skipped.map((entry) => `${entry.name}: ${entry.reason}`)
    const text = error ?? [`Closed ${closed.length}`, ...kept].join(' · ')
    set(staleReport, { text, failed: error !== null || kept.length > 0 })
  } catch {
    set(staleReport, { text: 'The plugin worker did not answer', failed: true })
  }
  set(cleaning, false)
  await load()
}

async function focusArchitect(): Promise<void> {
  try {
    set(focusError, (await plugin.request('focusArchitect', null)).error)
  } catch {
    set(focusError, 'The plugin worker did not answer')
  }
}

async function compact(target: ContextRow['target']): Promise<void> {
  const { paneId } = target
  try {
    const { error } = await plugin.request('compact', target)
    set(compactResult, { paneId, text: error ?? 'Compact sent', failed: error !== null })
  } catch {
    set(compactResult, { paneId, text: 'The plugin worker did not answer', failed: true })
  }
  await load()
}

// Hidden component panels are closed, which ends the polling.
async function loadHere(): Promise<void> {
  try {
    set(here, (await plugin.request('machine-labels', null)).here)
  } catch {
    set(here, null)
  }
}

export function setup(): void {
  watchOrgSwitcher()
  void loadHere()
  void load()
  setInterval(() => void load(), POLL_MS)
}

function ContextMeter({ row }: { row: ContextRow }) {
  const result = read(compactResult)
  return (
    <Stack gap="xs">
      <Text size="sm" tone={row.tone}>
        {row.text}
      </Text>
      <Button disabled={row.blocked !== null} onPress={() => void compact(row.target)}>
        Compact
      </Button>
      {row.blocked ? (
        <Text muted size="sm">
          {row.blocked}
        </Text>
      ) : null}
      {result?.paneId === row.target.paneId ? (
        <Text size="sm" tone={result.failed ? 'danger' : 'neutral'}>
          {result.text}
        </Text>
      ) : null}
    </Stack>
  )
}

function WorkerRow({
  worker,
  tone,
  context,
  idleMs,
  target,
  paused
}: {
  worker: Worker
  tone: (typeof GROUPS)[number]['tone']
  context: ContextRow | undefined
  idleMs: number | undefined
  target: ContextRow['target'] | undefined
  paused: boolean
}) {
  const agent = [worker.runtime, worker.provider, worker.model ?? 'model unknown']
  return (
    <Stack gap="xs">
      <Row justify="between">
        {/* One Text, so a long name cannot squeeze the dot under its first letter. */}
        <Text truncate>
          <Text tone={tone}>●</Text> {worker.name}
        </Text>
        <Badge>{worker.role}</Badge>
      </Row>
      <Text muted size="sm" truncate>
        {[read(here), worker.ticketId ?? 'No ticket', ...agent].filter(Boolean).join(' · ')}
      </Text>
      {idleMs === undefined ? null : (
        <Text size="sm" tone="warning" weight="semibold">{`Idle for ${duration(idleMs)}`}</Text>
      )}
      {paused ? (
        <Text size="sm" tone="warning">
          Paused
        </Text>
      ) : null}
      {context ? <ContextMeter row={context} /> : null}
      {target ? <WorkerControls worker={worker} target={target} reload={load} /> : null}
    </Stack>
  )
}

function IdleActions({ idle }: { idle: IdleWorker[] }) {
  const confirmed = read(confirming)
  const report = read(closeReport)
  const busy = read(closing)
  return (
    <Stack gap="xs">
      {confirmed ? (
        <Card
          title={`Close ${confirmed.length} idle workers?`}
          description="Their panes and anything still running in them end."
        >
          <Stack gap="xs">
            {confirmed.map(({ target, idleMs }) => (
              <Text key={target.paneId} size="sm">{`${target.name} · ${duration(idleMs)}`}</Text>
            ))}
            <Row gap="xs">
              <Button tone="danger" onPress={() => void closeIdle(confirmed)}>Confirm close</Button>
              <Button onPress={() => set(confirming, null)}>Cancel</Button>
            </Row>
          </Stack>
        </Card>
      ) : idle.length > 0 ? (
        <Button
          disabled={busy}
          onPress={() => {
            set(closeReport, null)
            set(confirming, idle)
          }}
        >{`Close idle workers (${idle.length})`}</Button>
      ) : null}
      {report ? (
        <Text size="sm" tone={report.failed ? 'danger' : 'neutral'}>
          {report.text}
        </Text>
      ) : null}
    </Stack>
  )
}

function StaleSessions({ stale }: { stale: StaleSession[] }) {
  const confirmed = read(confirmingStale)
  const report = read(staleReport)
  const busy = read(cleaning)
  const listed = confirmed ?? stale
  return (
    <Stack gap="xs">
      {listed.length > 0 ? (
        <Card
          title={
            confirmed ? `Close ${listed.length} stale sessions?` : `Stale sessions (${listed.length})`
          }
          description={
            confirmed
              ? 'Their panes and anything still running in them end.'
              : 'Their ticket closed over 24 hours ago.'
          }
        >
          <Stack gap="xs">
            {listed.map(({ target }) => (
              <Row key={target.paneId} justify="between" gap="sm" wrap>
                <Text size="sm">{`${target.name} · ${target.ticketId}`}</Text>
                <RelativeTime at={target.closedAt} />
              </Row>
            ))}
            {confirmed ? (
              <Row gap="xs" wrap>
                <Button tone="danger" onPress={() => void closeStale(confirmed)}>Confirm close</Button>
                <Button onPress={() => set(confirmingStale, null)}>Cancel</Button>
              </Row>
            ) : (
              <Button
                disabled={busy}
                onPress={() => {
                  set(staleReport, null)
                  set(confirmingStale, stale)
                }}
              >
                Clean up
              </Button>
            )}
          </Stack>
        </Card>
      ) : null}
      {report ? (
        <Text size="sm" tone={report.failed ? 'danger' : 'neutral'}>
          {report.text}
        </Text>
      ) : null}
    </Stack>
  )
}

function ArchitectCard({
  architect,
  active,
  context
}: {
  architect: Architect
  active: string
  context: ContextRow | undefined
}) {
  const failed = read(focusError)
  const { agent, queued, lastWakeAt, error } = architect
  return (
    <Card title="Architect" description={agent ? agent.status : 'Not running'}>
      <Stack gap="xs">
        <Row justify="between" gap="sm" wrap>
          <Text muted>Active workers</Text>
          <Text>{active}</Text>
        </Row>
        <Row justify="between" gap="sm" wrap>
          <Text muted>Queue depth</Text>
          <Text>{queued === null ? 'Unknown' : String(queued)}</Text>
        </Row>
        <Row justify="between" gap="sm" wrap>
          <Text muted>Last wake</Text>
          {lastWakeAt ? <RelativeTime at={lastWakeAt} /> : <Text>Unknown</Text>}
        </Row>
        {error ? <Text muted size="sm">{error}</Text> : null}
        {context ? <ContextMeter row={context} /> : null}
        <Button disabled={!agent} onPress={() => void focusArchitect()}>
          Go to pane
        </Button>
        {failed ? <Text tone="danger">{failed}</Text> : null}
      </Stack>
    </Card>
  )
}

function CompactBanner({ context }: { context: Record<string, ContextRow> }) {
  const over = Object.values(context).filter((row) => row.level === 'alert')
  return over.length === 0 ? null : (
    <Callout tone="warning" title="Hand off to a fresh agent">
      <Stack gap="sm">
        <Text>These sessions are past the context handoff threshold.</Text>
        {over.map((row) => (
          <Stack key={row.target.paneId} gap="xs">
            <Text weight="semibold">{row.target.name}</Text>
            <ContextMeter row={row} />
          </Stack>
        ))}
      </Stack>
    </Callout>
  )
}

export default function Panel() {
  const current = read(workers)
  const list = current?.list
  const matches = useSessionMatcher()
  const architect = current?.architect
  const showArchitect = architect
    ? matches(architect.agent?.name ?? '', 'architect', null)
    : false
  const groups = list
    ? GROUPS.map((group) => ({
        ...group,
        workers: list.groups[group.status].filter((w) => matches(w.name, w.role, w.ticketId))
      })).filter((group) => group.workers.length > 0)
    : []
  return (
    <Stack gap="md">
      <OrgSwitcher />
      <Row justify="between">
        <Heading>Workers</Heading>
        {list ? <Badge>{`${list.total}/${current!.max}`}</Badge> : null}
      </Row>
      {current ? <CompactBanner context={current.context} /> : null}
      {current ? <IdleActions idle={current.idle} /> : null}
      {current ? <StaleSessions stale={current.stale} /> : null}
      {list || architect ? <SessionFilterBar /> : null}
      {architect && showArchitect ? (
        <ArchitectCard
          architect={architect}
          active={list ? `${list.total}/${current!.max}` : 'Unknown'}
          context={current!.context[architect.paneId ?? '']}
        />
      ) : null}
      {current === null ? <Text muted>Loading workers</Text> : null}
      {current?.error ? <Text muted>{current.error}</Text> : null}
      {list?.total === 0 ? <Text muted>No active workers</Text> : null}
      {groups.map((group) => (
        <Stack key={group.status} gap="sm">
          <Text weight="semibold">{`${group.title} (${group.workers.length})`}</Text>
          {group.workers.map((worker) => (
            <WorkerRow
              key={worker.paneId}
              worker={worker}
              tone={group.tone}
              context={current!.context[worker.paneId]}
              idleMs={current!.idle.find((w) => w.target.paneId === worker.paneId)?.idleMs}
              target={current!.targets[worker.paneId]}
              paused={current!.paused.includes(worker.paneId)}
            />
          ))}
        </Stack>
      ))}
      {list && list.total > 0 && groups.length === 0 && !showArchitect ? (
        <Text muted>No matching sessions</Text>
      ) : null}
      {list?.hidden ? <Text muted>{`${list.hidden} more not shown`}</Text> : null}
      {current ? <AuditLog entries={current.audit} /> : null}
    </Stack>
  )
}
