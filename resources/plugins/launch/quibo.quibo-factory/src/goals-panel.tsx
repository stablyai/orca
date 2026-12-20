import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Heading,
  Input,
  plugin,
  read,
  Row,
  Select,
  set,
  Stack,
  Table,
  Text
} from 'orca'
import { OrgSwitcher, watchOrgSwitcher } from './org-switcher'
import { watchOrganisation } from './org-switch'
import type { GoalChange, GoalSummary, GoalsView } from './goals-protocol'
import { SampleNotice } from './sample-notice'

const view = atom<GoalsView | null>(null)
const note = atom('')
const failure = atom('')
const busy = atom(false)
// Unsaved field text, keyed by field.
const fields = atom<Record<string, string>>({})

const field = (key: string) => read(fields)[key] ?? ''
const type = (key: string) => (value: string) => set(fields, { ...read(fields), [key]: value })

async function load(): Promise<void> {
  try {
    set(view, await plugin.request('goals', null))
    set(note, '')
  } catch {
    set(note, 'The plugin worker did not answer')
  }
}

async function save(change: GoalChange, used: string[]): Promise<void> {
  const organisation = read(view)?.organisation
  if (!organisation || read(busy)) {
    return
  }
  set(busy, true)
  try {
    const { error } = await plugin.request('goalSave', { ...change, organisation })
    set(failure, error ?? '')
    if (!error) {
      const kept = Object.entries(read(fields)).filter(([key]) => !used.includes(key))
      set(fields, Object.fromEntries(kept))
      await load()
    }
  } catch {
    set(failure, 'The plugin worker did not answer')
  } finally {
    set(busy, false)
  }
}

export function setup(): void {
  watchOrgSwitcher()
  watchOrganisation(() => {
    set(view, null)
    set(fields, {})
    set(failure, '')
    return load()
  })
  void load()
}

const COLUMNS = [
  { key: 'title', label: 'Milestone' },
  { key: 'tickets', label: 'Tickets done' }
]

function textField(key: string, label: string, placeholder?: string) {
  return <Input label={label} placeholder={placeholder} value={field(key)} onChange={type(key)} />
}

function saveButton(label: string, change: () => GoalChange, used: string[]) {
  return (
    <Button
      variant="outline"
      disabled={read(busy) || used.some((key) => !field(key).trim())}
      onPress={() => void save(change(), used)}
    >
      {label}
    </Button>
  )
}

function goalEditor(goal: GoalSummary) {
  const current = `current:${goal.id}`
  const milestone = `milestone:${goal.id}`
  const linkTo = `linkTo:${goal.id}`
  const ticket = `ticket:${goal.id}`
  return (
    <Card>
      <Stack gap="xs">
        {textField(current, `New value for ${goal.metric}`)}
        {saveButton(
          'Update value',
          () => ({ action: 'measure', goalId: goal.id, current: field(current) }),
          [current]
        )}
        {textField(milestone, 'New milestone')}
        {saveButton(
          'Add milestone',
          () => ({ action: 'addMilestone', goalId: goal.id, title: field(milestone) }),
          [milestone]
        )}
        {goal.milestones.length > 0 ? (
          <Stack gap="xs">
            <Select
              label="Milestone"
              value={field(linkTo)}
              options={goal.milestones.map(({ id, title }) => ({ value: id, label: title }))}
              onChange={type(linkTo)}
            />
            <Select
              label="Ticket"
              value={field(ticket)}
              options={(read(view)?.tickets ?? []).map(({ id, title }) => ({
                value: id,
                label: title.slice(0, 200)
              }))}
              onChange={type(ticket)}
            />
            {saveButton(
              'Link ticket',
              () => ({ action: 'link', milestoneId: field(linkTo), ticketId: field(ticket) }),
              [linkTo, ticket]
            )}
          </Stack>
        ) : null}
      </Stack>
    </Card>
  )
}

function newGoal() {
  return (
    <Card>
      <Stack gap="xs">
        <Heading>New goal</Heading>
        {textField('title', 'Title')}
        {textField('metric', 'Metric')}
        {textField('target', 'Target')}
        {textField('budget', 'Budget (USD)')}
        {textField('deadline', 'Deadline', 'YYYY-MM-DD')}
        {saveButton(
          'Create goal',
          () => ({
            action: 'create',
            title: field('title'),
            metric: field('metric'),
            target: field('target'),
            budget: field('budget'),
            deadline: field('deadline')
          }),
          ['title', 'metric', 'target', 'budget', 'deadline']
        )}
      </Stack>
    </Card>
  )
}

function goalSection(goal: GoalSummary) {
  return (
    <Stack key={goal.id} gap="xs">
      <Row justify="between">
        <Heading>{goal.title}</Heading>
        {goal.closed ? (
          <Badge>Closed</Badge>
        ) : (
          <Badge tone={goal.offTrack ? 'warning' : 'success'}>
            {goal.offTrack ? 'Off track' : 'On track'}
          </Badge>
        )}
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
      {read(view)?.organisation ? (
        <Stack gap="xs">
          {goal.closed ? null : goalEditor(goal)}
          {saveButton(
            goal.closed ? 'Reopen goal' : 'Close goal',
            () => ({ action: goal.closed ? 'reopen' : 'close', goalId: goal.id }),
            []
          )}
        </Stack>
      ) : null}
    </Stack>
  )
}

export default function Panel() {
  const current = read(view)
  return (
    <Stack gap="md">
      <OrgSwitcher />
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
      {read(failure) ? <Callout tone="danger">{read(failure)}</Callout> : null}
      {current?.goals.map(goalSection)}
      {current?.organisation ? newGoal() : null}
    </Stack>
  )
}
