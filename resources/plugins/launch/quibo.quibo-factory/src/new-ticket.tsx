import {
  atom,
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
  Text,
  Textarea
} from 'orca'
import type { NewTicketForm } from './new-ticket-protocol'

const open = atom(false)
const form = atom<NewTicketForm | null>(null)
const failure = atom('')
const busy = atom(false)
const fields = atom<Record<string, string>>({})

const NO_ANSWER = 'The plugin worker did not answer'
// Select rejects empty option values.
const NO_WORKFLOW = ' '

const field = (key: string) => read(fields)[key] ?? ''
const type = (key: string) => (value: string) => set(fields, { ...read(fields), [key]: value })
const projectId = () =>
  field('project') || (read(form)?.projects.length === 1 ? read(form)!.projects[0].id : '')

export const newTicketOpen = () => read(open)

export function closeNewTicket(): void {
  set(open, false)
  set(form, null)
  set(fields, {})
  set(failure, '')
}

export async function openNewTicket(): Promise<void> {
  set(open, true)
  try {
    set(form, await plugin.request('ticketForm', null))
  } catch {
    set(failure, NO_ANSWER)
  }
}

async function create(created: () => Promise<void>): Promise<void> {
  const organisation = read(form)?.organisation
  if (!organisation || read(busy)) {
    return
  }
  set(busy, true)
  try {
    const { error } = await plugin.request('ticketCreate', {
      organisation,
      projectId: projectId(),
      title: field('title'),
      body: field('body'),
      priority: field('priority'),
      workflowName: field('workflow').trim()
    })
    set(failure, error ?? '')
    if (!error) {
      closeNewTicket()
      await created()
    }
  } catch {
    set(failure, NO_ANSWER)
  } finally {
    set(busy, false)
  }
}

export function NewTicket({ created }: { created: () => Promise<void> }) {
  const current = read(form)
  const usable = current !== null && (current.sample || current.organisation !== null)
  const missing = !field('title').trim() || !projectId()
  const problem = read(failure) || current?.error
  return (
    <Card>
      <Stack gap="xs">
        <Heading>New ticket</Heading>
        {current === null && !problem ? <Text muted>Loading projects</Text> : null}
        {usable ? (
          <Stack gap="xs">
            <Input label="Title" value={field('title')} onChange={type('title')} />
            <Textarea
              label="Description (optional)"
              rows={4}
              value={field('body')}
              onChange={type('body')}
            />
            <Select
              label="Project"
              placeholder="Choose a project"
              value={projectId()}
              options={current.projects.map(({ id, name }) => ({ value: id, label: name }))}
              onChange={type('project')}
            />
            <Select
              label="Workflow"
              value={field('workflow') || NO_WORKFLOW}
              options={[
                { value: NO_WORKFLOW, label: 'No workflow' },
                ...current.workflows.map((name) => ({ value: name, label: name }))
              ]}
              onChange={type('workflow')}
            />
            <Input
              label="Priority (optional whole number)"
              value={field('priority')}
              onChange={type('priority')}
            />
            {current.projects.length === 0 ? (
              <Text muted size="xs">
                This organisation has no projects yet. Add one before creating tickets.
              </Text>
            ) : null}
            {current.sample ? (
              <Text muted size="xs">
                Sample data is on, so no ticket is created.
              </Text>
            ) : missing ? (
              <Text muted size="xs">
                A title and a project are required.
              </Text>
            ) : null}
          </Stack>
        ) : null}
        {problem ? <Callout tone="danger">{problem}</Callout> : null}
        <Row gap="xs">
          {usable ? (
            <Button
              disabled={read(busy) || current.sample || missing}
              onPress={() => void create(created)}
            >
              Create ticket
            </Button>
          ) : null}
          <Button variant="ghost" onPress={closeNewTicket}>
            Cancel
          </Button>
        </Row>
      </Stack>
    </Card>
  )
}
