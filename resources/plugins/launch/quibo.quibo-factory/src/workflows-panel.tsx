import { atom, Badge, Button, Callout, Card, EmptyState, Heading, Input, plugin, read, Row, Select, set, Stack, Switch, Text, update } from 'orca'
import { watchOrganisation } from './org-switch'
import { SampleNotice } from './sample-notice'
import type { OrgConfigView, RunnerKind, WorkflowsView, WorkflowView } from './workflows-protocol'

const view = atom<WorkflowsView | null>(null)
const orgConfig = atom<OrgConfigView | null>(null)
type DraftStep = WorkflowView['steps'][number] & { key: string }
type Draft = Omit<WorkflowView, 'steps'> & {
  steps: DraftStep[]
  create: boolean
  secrets: string
}

const draft = atom<Draft | null>(null)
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

async function fetchOrgConfig(): Promise<void> {
  try {
    set(orgConfig, await plugin.request('orgConfig', {}))
  } catch (cause) {
    set(orgConfig, {
      configured: true,
      workflows: [],
      rolePacks: [],
      skills: [],
      agents: [],
      error: cause instanceof Error ? cause.message : String(cause)
    })
  }
}

async function fetchView(): Promise<string | null> {
  const next = await plugin.request('workflows', {})
  set(view, next)
  await fetchOrgConfig()
  return next.error
}

export function setup(): void {
  watchOrganisation(() => {
    set(view, null)
    set(draft, null)
    set(failure, '')
    return attempt(fetchView)
  })
  void attempt(fetchView)
}

function edit(workflow: WorkflowView, create: boolean): void {
  set(failure, '')
  const steps = workflow.steps.map(newStep)
  set(draft, { ...workflow, steps, create, secrets: workflow.requiredSecrets.join(', ') })
}

// Step names may repeat, so rows need their own identity while being edited.
let stepSerial = 0
function newStep(step: WorkflowView['steps'][number]): DraftStep {
  stepSerial += 1
  return { ...step, key: `step-${stepSerial}` }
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
    const { create, secrets, steps, ...workflow } = current
    const requiredSecrets = secrets
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
    const next = await plugin.request('workflowSave', {
      organisation,
      create,
      workflow: {
        ...workflow,
        steps: steps.map(({ name, needsApproval }) => ({ name, needsApproval })),
        requiredSecrets
      }
    })
    if (next.error !== null) {
      return next.error
    }
    set(draft, null)
    return fetchView()
  })

function change(next: Partial<Draft>): void {
  update(draft, (current) => (current ? { ...current, ...next } : current))
}

function changeStep(key: string, next: Partial<WorkflowView['steps'][number]> | null): void {
  update(draft, (current) =>
    current
      ? {
          ...current,
          steps: current.steps.flatMap((step) =>
            step.key !== key ? [step] : next ? [{ ...step, ...next }] : []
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
            <Row key={step.key} gap="sm" wrap>
              <Input
                label={`Step ${index + 1}`}
                value={step.name}
                onChange={(name) => changeStep(step.key, { name })}
              />
              <Switch
                label="Needs approval"
                checked={step.needsApproval}
                onChange={(needsApproval) => changeStep(step.key, { needsApproval })}
              />
              <Button size="sm" variant="ghost" onPress={() => changeStep(step.key, null)}>
                Remove
              </Button>
            </Row>
          ))}
          <Row>
            <Button
              size="sm"
              variant="outline"
              onPress={() =>
                change({ steps: [...current.steps, newStep({ name: '', needsApproval: false })] })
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
        onChange={(value) => {
          const picked = RUNNERS.find((runner) => runner.value === value)
          if (picked) {
            change({ runner: { kind: picked.value } })
          }
        }}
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
      <Switch
        label="Disabled: tickets cannot be given this workflow or start it"
        checked={current.disabled ?? false}
        onChange={(disabled) => change({ disabled })}
      />
      {read(failure) ? <Callout tone="danger" title={read(failure)} /> : null}
      <Row gap="sm">
        <Button
          size="sm"
          disabled={
            read(busy) ||
            !current.name.trim() ||
            (current.runner.kind === 'machine' && !current.runner.machineId)
          }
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

const numbered = (steps: WorkflowView['steps']) =>
  steps.map((step, index) => ({ ...step, label: `${index + 1}. ${step.name}` }))

function List({ data }: { data: WorkflowsView }) {
  const names = new Map(data.machines.map((machine) => [machine.id, machine.name]))
  return (
    <Stack gap="md">
      <Row>
        <Button
          size="sm"
          variant="outline"
          disabled={data.sample}
          onPress={() => edit(blank, true)}
        >
          New workflow
        </Button>
      </Row>
      {data.workflows.length === 0 ? (
        <EmptyState title="No workflows" description="This organisation has no workflows yet." />
      ) : null}
      {data.workflows.map((workflow) => (
        <Card key={workflow.name} title={workflow.name}>
          <Stack gap="xs">
            {workflow.disabled ? (
              <Row>
                <Badge tone="warning">Disabled</Badge>
              </Row>
            ) : null}
            {numbered(workflow.steps).map((step) => (
              <Row key={step.label} gap="sm" wrap>
                <Text size="sm">{step.label}</Text>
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
              <Button
                size="sm"
                variant="outline"
                disabled={data.sample}
                onPress={() => edit(workflow, false)}
              >
                Edit
              </Button>
            </Row>
          </Stack>
        </Card>
      ))}
    </Stack>
  )
}

function OrgConfigSection({ config }: { config: OrgConfigView | null }) {
  if (!config) {
    return null
  }
  const ready = config.configured && !config.error
  return (
    <Stack gap="md">
      <Row justify="between" gap="sm" wrap>
        <Heading level={2}>Organisation config</Heading>
        <Badge>{config.sample ? 'Sample data' : 'Read only'}</Badge>
      </Row>
      <Text muted size="sm">
        Read from the org-config checkout in Git. Change these through a pull request, not here.
      </Text>
      {config.error ? <Callout tone="danger" title={config.error} /> : null}
      {config.configured ? null : (
        <EmptyState
          title="No org config folder"
          description="Add org=/path/to/org-config under Library folders in the plugin settings."
        />
      )}
      {ready ? (
        <Stack gap="md">
          <Heading level={3}>Workflows</Heading>
          {config.workflows.length === 0 ? (
            <EmptyState title="No workflows" description="The org config has no workflows/*.yaml." />
          ) : null}
          {config.workflows.map((workflow) => (
            <Card key={workflow.name} title={workflow.name}>
              <Stack gap="xs">
                {workflow.steps.map((step, index) => (
                  <Row key={`${index}:${step.id}`} gap="sm" wrap>
                    <Text size="sm">{`${index + 1}. ${step.id}`}</Text>
                    <Badge>{step.role}</Badge>
                    {step.gate ? <Badge tone="warning">Gate</Badge> : null}
                  </Row>
                ))}
              </Stack>
            </Card>
          ))}
          <Heading level={3}>Role packs</Heading>
          {config.rolePacks.length === 0 ? (
            <EmptyState title="No role packs" description="The org config has no roles/*.yaml." />
          ) : null}
          {config.rolePacks.map((pack) => (
            <Card key={pack.role} title={pack.role}>
              <Stack gap="xs">
                <Text muted size="sm">{`Skills: ${pack.skills.join(', ') || 'none'}`}</Text>
                <Text muted size="sm">{`Model: ${pack.model ?? 'default'}`}</Text>
                {pack.tools.length > 0 ? (
                  <Text muted size="sm">{`Tools: ${pack.tools.join(', ')}`}</Text>
                ) : null}
                {pack.environment ? (
                  <Text muted size="sm">{`Environment: ${pack.environment}`}</Text>
                ) : null}
              </Stack>
            </Card>
          ))}
          <Heading level={3}>Skills</Heading>
          {config.skills.length === 0 ? (
            <EmptyState title="No skills" description="The org config has no skills/ folder entries." />
          ) : null}
          {config.skills.map((skill) => (
            <Card key={skill.path} title={skill.title} description={skill.summary}>
              <Text muted size="sm">{skill.path}</Text>
            </Card>
          ))}
          <Heading level={3}>Agents</Heading>
          {config.agents.length === 0 ? (
            <EmptyState title="No agents" description="The org config has no agents/ folder entries." />
          ) : null}
          {config.agents.map((agent) => (
            <Card key={agent.path} title={agent.title} description={agent.summary}>
              <Text muted size="sm">{agent.path}</Text>
            </Card>
          ))}
        </Stack>
      ) : null}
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
      <SampleNotice
        sample={data?.sample}
        error={data?.error}
        reload={() => {
          set(draft, null)
          return attempt(fetchView)
        }}
      />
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
      {!read(draft) ? <OrgConfigSection config={read(orgConfig)} /> : null}
    </Stack>
  )
}
