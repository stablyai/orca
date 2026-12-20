import {
  atom,
  Badge,
  Button,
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
import { OrgSwitcher, watchOrgSwitcher } from './org-switcher'
import { watchOrganisation } from './org-switch'
import { SampleNotice } from './sample-notice'
import type { MachineRow, Machines } from './machines-protocol'

const POLL_MS = 5000

const STATUS = {
  online: { label: 'Online', tone: 'success' },
  offline: { label: 'Offline', tone: 'danger' },
  'not-claiming': { label: 'Not claiming', tone: 'warning' }
} as const

const machines = atom<Machines | null>(null)
const switching = atom<string | null>(null)
const confirming = atom(false)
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
  watchOrgSwitcher()
  watchOrganisation(() => {
    set(machines, null)
    set(confirming, false)
    set(switchError, null)
    return load()
  })
  void load()
  setInterval(() => void load(), POLL_MS)
}

type CardProps = { machine: MachineRow; person: boolean; sample?: boolean }

function MachineCard({ machine, person, sample }: CardProps) {
  const status = STATUS[machine.status]
  const agents = `${machine.agentCount} ${machine.agentCount === 1 ? 'agent' : 'agents'}`
  return (
    <Card>
      <Stack gap="xs">
        <Row wrap justify="between">
          <Text truncate>{machine.name}</Text>
          <Badge tone={status.tone}>{status.label}</Badge>
        </Row>
        <Text muted size="sm">
          {[agents, machine.reason].filter(Boolean).join(' · ')}
        </Text>
        <Switch
          label="Run agents"
          checked={machine.runAgents}
          disabled={sample || !person || read(switching) !== null}
          onChange={(on) => {
            if (on && machine.self) {
              set(confirming, true)
            } else {
              void setRunAgents(machine.id, on)
            }
          }}
        />
        {machine.self && !machine.runAgents && read(confirming) ? (
          <Stack gap="xs">
            <Text size="sm" tone="warning">
              This app signs in with this computer&apos;s token. With Run agents on, it can no longer
              approve, reject or change machines, or turn this off again. First set up another
              computer with Run agents off: run quibo-engine machine add and token issue, and keep
              that token on that computer only, where agents cannot read it.
            </Text>
            <Row wrap gap="xs">
              <Button
                tone="danger"
                disabled={read(switching) !== null}
                onPress={() => {
                  set(confirming, false)
                  void setRunAgents(machine.id, true)
                }}
              >
                Run agents on this computer
              </Button>
              <Button onPress={() => set(confirming, false)}>Cancel</Button>
            </Row>
          </Stack>
        ) : null}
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
      <OrgSwitcher />
      <Heading>Machines</Heading>
      <SampleNotice sample={current?.sample} error={current?.error} reload={load} />
      {error ? <Text tone="danger">{error}</Text> : null}
      {current && !current.error && rows.length === 0 ? (
        <Text muted>
          {current.configured ? 'No machines registered yet' : 'The engine is not configured'}
        </Text>
      ) : null}
      {current && !current.person ? (
        <Text size="sm" tone="warning">
          This app signs in as a runner, so it cannot approve, reject or change machines. Do that
          from another computer that has Run agents off. Reinstalling or upgrading the engine service also turns Run
          agents off.
        </Text>
      ) : null}
      {rows.map((machine) => (
        <MachineCard
          key={machine.id}
          machine={machine}
          person={current?.person !== false}
          sample={current?.sample}
        />
      ))}
    </Stack>
  )
}
