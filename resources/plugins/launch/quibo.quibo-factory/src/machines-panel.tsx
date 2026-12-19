import {
  atom,
  Badge,
  Card,
  Heading,
  plugin,
  read,
  Row,
  set,
  Stack,
  Switch,
  Text
} from 'orca'
import type { MachineRow, Machines } from './machines-protocol'

const POLL_MS = 5000

const STATUS = {
  online: { label: 'Online', tone: 'success' },
  offline: { label: 'Offline', tone: 'danger' },
  'not-claiming': { label: 'Not claiming', tone: 'warning' }
} as const

const machines = atom<Machines | null>(null)
const switching = atom<string | null>(null)
const switchError = atom<string | null>(null)

let loading: Promise<void> | null = null

function load(): Promise<void> {
  loading ??= plugin
    .request('machines', null)
    .then((result) => set(machines, result))
    .catch(() =>
      set(machines, { configured: true, machines: [], error: 'The plugin worker did not answer' })
    )
    .finally(() => {
      loading = null
    })
  return loading
}

async function setRunAgents(machineId: string, runAgents: boolean): Promise<void> {
  set(switching, machineId)
  set(switchError, null)
  try {
    const result = await plugin.request('machine-run-agents', { machineId, runAgents })
    set(switchError, result.error)
    // A poll already in flight may predate the change.
    await loading
    await load()
  } catch {
    set(switchError, 'The plugin worker did not answer')
  } finally {
    set(switching, null)
  }
}

// Hidden component panels are closed, which ends the polling.
export function setup(): void {
  void load()
  setInterval(() => void load(), POLL_MS)
}

function MachineCard({ machine }: { machine: MachineRow }) {
  const status = STATUS[machine.status]
  const agents = `${machine.agentCount} ${machine.agentCount === 1 ? 'agent' : 'agents'}`
  return (
    <Card>
      <Stack gap="xs">
        <Row justify="between">
          <Row gap="xs">
            <Text tone={status.tone}>●</Text>
            <Text truncate>{machine.name}</Text>
          </Row>
          <Badge>{status.label}</Badge>
        </Row>
        <Text muted size="sm">
          {[agents, machine.reason].filter(Boolean).join(' · ')}
        </Text>
        <Switch
          label="Run agents"
          checked={machine.runAgents}
          disabled={read(switching) !== null}
          onChange={(on) => void setRunAgents(machine.id, on)}
        />
      </Stack>
    </Card>
  )
}

export default function MachinesPanel() {
  const current = read(machines)
  const rows = current?.machines ?? []
  const error = read(switchError) ?? current?.error
  return (
    <Stack gap="md">
      <Heading>Machines</Heading>
      {error ? <Text tone="danger">{error}</Text> : null}
      {current && !current.error && rows.length === 0 ? (
        <Text muted>
          {current.configured ? 'No machines registered yet' : 'The engine is not configured'}
        </Text>
      ) : null}
      {rows.map((machine) => (
        <MachineCard key={machine.id} machine={machine} />
      ))}
    </Stack>
  )
}
