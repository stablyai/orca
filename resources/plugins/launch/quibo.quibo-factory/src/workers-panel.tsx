import { atom, Badge, Heading, plugin, read, Row, set, Stack, Text } from 'orca'
import type { Worker, Workers, WorkerStatus } from './workers-protocol'

const POLL_MS = 2000

const GROUPS = [
  { status: 'running', title: 'Running', tone: 'success' },
  { status: 'waiting', title: 'Waiting', tone: 'warning' },
  { status: 'error', title: 'Error', tone: 'danger' },
  { status: 'idle', title: 'Idle', tone: 'neutral' }
] as const satisfies readonly { status: WorkerStatus; title: string; tone: string }[]

const workers = atom<Workers | null>(null)
let loading = false

async function load(): Promise<void> {
  // A slow host must not stack requests.
  if (loading) {
    return
  }
  loading = true
  try {
    set(workers, await plugin.request('workers', null))
  } catch {
    set(workers, { list: null, max: 0, error: 'The plugin worker did not answer' })
  } finally {
    loading = false
  }
}

// Hidden component panels are closed, which ends the polling.
export function setup(): void {
  void load()
  setInterval(() => void load(), POLL_MS)
}

function WorkerRow({ worker, tone }: { worker: Worker; tone: (typeof GROUPS)[number]['tone'] }) {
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
    </Stack>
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
      {current === null ? <Text muted>Loading workers</Text> : null}
      {current?.error ? <Text muted>{current.error}</Text> : null}
      {list?.total === 0 ? <Text muted>No active workers</Text> : null}
      {list
        ? GROUPS.filter((group) => list.groups[group.status].length > 0).map((group) => (
            <Stack key={group.status} gap="sm">
              <Text weight="semibold">{`${group.title} (${list.groups[group.status].length})`}</Text>
              {list.groups[group.status].map((worker) => (
                <WorkerRow key={worker.paneId} worker={worker} tone={group.tone} />
              ))}
            </Stack>
          ))
        : null}
      {list?.hidden ? <Text muted>{`${list.hidden} more not shown`}</Text> : null}
    </Stack>
  )
}
