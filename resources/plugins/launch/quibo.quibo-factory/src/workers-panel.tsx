import {
  atom,
  Badge,
  Button,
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
import type { Architect, ContextRow, Worker, Workers, WorkerStatus } from './workers-protocol'

const POLL_MS = 2000

const GROUPS = [
  { status: 'running', title: 'Running', tone: 'success' },
  { status: 'waiting', title: 'Waiting', tone: 'warning' },
  { status: 'error', title: 'Error', tone: 'danger' },
  { status: 'idle', title: 'Idle', tone: 'neutral' }
] as const satisfies readonly { status: WorkerStatus; title: string; tone: string }[]

const workers = atom<Workers | null>(null)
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
      error: 'The plugin worker did not answer'
    })
  } finally {
    loading = false
  }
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
export function setup(): void {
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
  context
}: {
  worker: Worker
  tone: (typeof GROUPS)[number]['tone']
  context: ContextRow | undefined
}) {
  const agent = [worker.runtime, worker.provider, worker.model ?? 'model unknown']
  return (
    <Stack gap="xs">
      <Row justify="between">
        <Row gap="xs">
          <Text tone={tone}>●</Text>
          <Text truncate>{worker.name}</Text>
        </Row>
        <Badge>{worker.role}</Badge>
      </Row>
      <Text muted size="sm" truncate>
        {[worker.ticketId ?? 'No ticket', ...agent].filter(Boolean).join(' · ')}
      </Text>
      {context ? <ContextMeter row={context} /> : null}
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
        <Row justify="between">
          <Text muted>Active workers</Text>
          <Text>{active}</Text>
        </Row>
        <Row justify="between">
          <Text muted>Queue depth</Text>
          <Text>{queued === null ? 'Unknown' : String(queued)}</Text>
        </Row>
        <Row justify="between">
          <Text muted>Last wake</Text>
          {lastWakeAt ? <RelativeTime at={lastWakeAt} /> : <Text>Unknown</Text>}
        </Row>
        {error ? <Text muted size="sm">{error}</Text> : null}
        {context ? <ContextMeter row={context} /> : null}
        <Button disabled={!agent} onPress={() => void focusArchitect()}>
          Go to herdr pane
        </Button>
        {failed ? <Text tone="danger">{failed}</Text> : null}
      </Stack>
    </Card>
  )
}

export default function Panel() {
  const current = read(workers)
  const list = current?.list
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Workers</Heading>
        {list ? <Badge>{`${list.total}/${current!.max}`}</Badge> : null}
      </Row>
      {current?.architect ? (
        <ArchitectCard
          architect={current.architect}
          active={list ? `${list.total}/${current.max}` : 'Unknown'}
          context={current.context[current.architect.paneId ?? '']}
        />
      ) : null}
      {current === null ? <Text muted>Loading workers</Text> : null}
      {current?.error ? <Text muted>{current.error}</Text> : null}
      {list?.total === 0 ? <Text muted>No active workers</Text> : null}
      {list
        ? GROUPS.filter((group) => list.groups[group.status].length > 0).map((group) => (
            <Stack key={group.status} gap="sm">
              <Text weight="semibold">{`${group.title} (${list.groups[group.status].length})`}</Text>
              {list.groups[group.status].map((worker) => (
                <WorkerRow
                  key={worker.paneId}
                  worker={worker}
                  tone={group.tone}
                  context={current!.context[worker.paneId]}
                />
              ))}
            </Stack>
          ))
        : null}
      {list?.hidden ? <Text muted>{`${list.hidden} more not shown`}</Text> : null}
    </Stack>
  )
}
