import { atom, Badge, Button, Heading, plugin, read, Row, set, Stack, Table, Text } from 'orca'
import type { GoalSummary, GoalsView } from './goals-protocol'
import { SampleNotice } from './sample-notice'

const view = atom<GoalsView | null>(null)
const note = atom('')

async function load(): Promise<void> {
  try {
    set(view, await plugin.request('goals', null))
    set(note, '')
  } catch {
    set(note, 'The plugin worker did not answer')
  }
}

export function setup(): void {
  void load()
}

const COLUMNS = [
  { key: 'title', label: 'Milestone' },
  { key: 'tickets', label: 'Tickets done' }
]

function goalSection(goal: GoalSummary) {
  return (
    <Stack key={goal.id} gap="xs">
      <Row justify="between">
        <Heading>{goal.title}</Heading>
        <Badge>{goal.offTrack ? 'Off track' : 'On track'}</Badge>
      </Row>
      <Text>{`${goal.metric}: ${goal.current} of ${goal.target}`}</Text>
      <Text muted size="xs">
        {`$${goal.spent.toFixed(2)} of $${goal.budget.toFixed(2)} spent · due ${goal.deadline.slice(0, 10)} · ${goal.done} of ${goal.total} tickets done`}
      </Text>
      <Table
        label={`Milestones of ${goal.title}`}
        columns={COLUMNS}
        rows={goal.milestones.map((milestone) => ({
          key: milestone.id,
          cells: { title: milestone.title, tickets: `${milestone.done} of ${milestone.total}` }
        }))}
        emptyText="No milestones yet"
      />
    </Stack>
  )
}

export default function Panel() {
  const current = read(view)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Goals</Heading>
        <Button variant="ghost" onPress={() => void load()}>
          Refresh
        </Button>
      </Row>
      <SampleNotice sample={current?.sample} error={current?.error} reload={load} />
      {read(note) ? <Text muted>{read(note)}</Text> : null}
      {current?.error ? <Text tone="warning">{current.error}</Text> : null}
      {current && !current.configured ? (
        <Text muted>Set the engine URL and token file in the plugin settings.</Text>
      ) : null}
      {current?.configured && !current.error && current.goals.length === 0 ? (
        <Text muted>No goals yet</Text>
      ) : null}
      {current?.goals.map(goalSection)}
    </Stack>
  )
}
