import { atom, Badge, Button, Callout, Card, EmptyState, Heading, Input, plugin, read, Row, Select, set, Stack, Switch, Text, update } from 'orca'
import type { RunnerKind, WorkflowsView, WorkflowView } from './workflows-protocol'

const view = atom<WorkflowsView | null>(null)
const draft = atom<(WorkflowView & { create: boolean; secrets: string }) | null>(null)
const failure = atom('')
const busy = atom(false)

const RUNNERS: { value: RunnerKind; label: string }[] = [
  { value: 'local-only', label: 'Local machines only' },
  { value: 'cloud-only', label: 'Cloud only' },
  { value: 'any', label: 'Any machine' },
  { value: 'machine', label: 'One machine' }
]

async function attempt(run: () => Promise<string | null>): Promise<void> {
  if (read(busy)) {
    return
  }
  set(busy, true)
  try {
    set(failure, (await run()) ?? '')
  } catch (cause) {
    set(failure, cause instanceof Error ? cause.message : String(cause))
  } finally {
    set(busy, false)
  }
}

async function fetchView(): Promise<string | null> {
  const next = await plugin.request('workflows', {})
  set(view, next)
  return next.error
}

export function setup(): void {
  void attempt(fetchView)
}

function edit(workflow: WorkflowView, create: boolean): void {
  set(failure, '')
  set(draft, { ...workflow, create, secrets: workflow.requiredSecrets.join(', ') })
}

const blank: WorkflowView = {
  name: '',
  steps: [{ name: '', needsApproval: false }],
  runner: { kind: 'local-only' },
  requiredSecrets: []
}

const save = (organisation: string): Promise<void> =>
  attempt(async () => {
    const current = read(draft)
    if (!current) {
      return null
    }
    const { create, secrets, ...workflow } = current
    const requiredSecrets = secrets
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
    const next = await plugin.request('workflowSave', {
      organisation,
      create,
      workflow: { ...workflow, requiredSecrets }
    })
    if (next.error !== null) {
      return next.error
    }
    set(draft, null)
    return fetchView()
  })

function change(next: Partial<WorkflowView> & { secrets?: string }): void {
  update(draft, (current) => (current ? { ...current, ...next } : current))
}

function changeStep(index: number, next: Partial<WorkflowView['steps'][number]> | null): void {
  update(draft, (current) =>
    current
      ? {
          ...current,
          steps: current.steps.flatMap((step, at) =>
            at !== index ? [step] : next ? [{ ...step, ...next }] : []
          )
        }
      : current
  )
}

function Editor({ data }: { data: WorkflowsView }) {
  const current = read(draft)
  const organisation = data.organisation
  if (!current || !organisation) {
    return null
  }
  return (
    <Stack gap="md">
      <Heading>{current.create ? 'New workflow' : current.name}</Heading>
      {current.create ? (
        <Input label="Name" value={current.name} onChange={(name) => change({ name })} />
      ) : null}
      <Card title="Steps">
        <Stack gap="sm">
          {current.steps.map((step, index) => (
            <Row key={String(index)} gap="sm" wrap>
              <Input
                label={`Step ${index + 1}`}
                value={step.name}
                onChange={(name) => changeStep(index, { name })}
              />
              <Switch
                label="Needs approval"
                checked={step.needsApproval}
                onChange={(needsApproval) => changeStep(index, { needsApproval })}
              />
              <Button size="sm" variant="ghost" onPress={() => changeStep(index, null)}>
                Remove
              </Button>
            </Row>
          ))}
          <Row>
            <Button
              size="sm"
              variant="outline"
              onPress={() =>
                change({ steps: [...current.steps, { name: '', needsApproval: false }] })
              }
            >
              Add step
            </Button>
          </Row>
        </Stack>
      </Card>
      <Select
        label="Runs on"
        value={current.runner.kind}
        options={RUNNERS}
        onChange={(kind) => change({ runner: { kind: kind as RunnerKind } })}
      />
      {current.runner.kind === 'machine' ? (
        <Select
          label="Machine"
          placeholder="Pick a machine"
          value={current.runner.machineId}
          options={data.machines.map((machine) => ({ value: machine.id, label: machine.name }))}
          onChange={(machineId) => change({ runner: { kind: 'machine', machineId } })}
        />
      ) : null}
      <Input
        label="Required secret names, separated by commas"
        value={current.secrets}
        onChange={(secrets) => change({ secrets })}
      />
      {read(failure) ? <Callout tone="danger" title={read(failure)} /> : null}
      <Row gap="sm">
        <Button
          size="sm"
          disabled={read(busy) || !current.name.trim()}
          onPress={() => void save(organisation)}
        >
          Save
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onPress={() => {
            set(failure, '')
            set(draft, null)
          }}
        >
          Cancel
        </Button>
      </Row>
    </Stack>
  )
}

function List({ data }: { data: WorkflowsView }) {
  const names = new Map(data.machines.map((machine) => [machine.id, machine.name]))
  return (
    <Stack gap="md">
      <Row>
        <Button size="sm" variant="outline" onPress={() => edit(blank, true)}>
          New workflow
        </Button>
      </Row>
      {data.workflows.length === 0 ? (
        <EmptyState title="No workflows" description="This organisation has no workflows yet." />
      ) : null}
      {data.workflows.map((workflow) => (
        <Card key={workflow.name} title={workflow.name}>
          <Stack gap="xs">
            {workflow.steps.map((step, index) => (
              <Row key={String(index)} gap="sm" wrap>
                <Text size="sm">{`${index + 1}. ${step.name}`}</Text>
                {step.needsApproval ? <Badge tone="warning">Needs approval</Badge> : null}
              </Row>
            ))}
            <Text muted size="sm">
              {workflow.runner.kind === 'machine'
                ? `Runs on ${names.get(workflow.runner.machineId ?? '') ?? 'an unknown machine'}`
                : RUNNERS.find((runner) => runner.value === workflow.runner.kind)?.label}
            </Text>
            {workflow.requiredSecrets.length > 0 ? (
              <Text muted size="sm">{`Secrets: ${workflow.requiredSecrets.join(', ')}`}</Text>
            ) : null}
            <Row>
              <Button size="sm" variant="outline" onPress={() => edit(workflow, false)}>
                Edit
              </Button>
            </Row>
          </Stack>
        </Card>
      ))}
    </Stack>
  )
}

export default function Panel() {
  const data = read(view)
  return (
    <Stack gap="md">
      <Row justify="between" gap="sm" wrap>
        <Heading>Workflows</Heading>
        <Button size="sm" variant="outline" disabled={read(busy)} onPress={() => void attempt(fetchView)}>
          Refresh
        </Button>
      </Row>
      {data?.organisation ? (
        <Text muted size="sm">{`Organisation engine: ${data.organisation}. Owners and admins can change these.`}</Text>
      ) : null}
      {!data ? <Text muted>Loading</Text> : null}
      {data && !data.organisation && !data.error ? (
        <EmptyState
          title="No organisation"
          description="Set the engine URL in the plugin settings, and turn sample data off."
        />
      ) : null}
      {read(failure) && !read(draft) ? <Callout tone="danger" title={read(failure)} /> : null}
      {read(draft) && data ? <Editor data={data} /> : null}
      {!read(draft) && data?.organisation ? <List data={data} /> : null}
    </Stack>
  )
}
