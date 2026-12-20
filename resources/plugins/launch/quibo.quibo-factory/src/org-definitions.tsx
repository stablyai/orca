import { atom, Badge, Button, Callout, Card, Heading, Input, plugin, read, Row, set, Stack, Text, Textarea, update } from 'orca'
import type { DefinitionKind, OrgDefinition, OrgDefinitions } from './agents-protocol'
import { template } from './definition-editor'

type Draft = {
  organisation: string
  kind: DefinitionKind
  name: string
  content: string
  /** Null until the engine has it. */
  version: number | null
}

const list = atom<OrgDefinitions | null>(null)
export const orgEditor = atom<Draft | null>(null)
const failure = atom('')
const busy = atom(false)

const message = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause))

export function forgetOrgDefinitions(): void {
  set(list, null)
  set(orgEditor, null)
  set(failure, '')
}

export async function loadOrgDefinitions(): Promise<void> {
  try {
    set(list, await plugin.request('orgDefinitions', {}))
  } catch (cause) {
    set(list, { organisation: null, definitions: [], error: message(cause) })
  }
}

async function attempt(run: () => Promise<string | null>): Promise<void> {
  if (read(busy)) {
    return
  }
  set(busy, true)
  try {
    set(failure, (await run()) ?? '')
  } catch (cause) {
    set(failure, message(cause))
  } finally {
    set(busy, false)
  }
}

function edit(draft: Draft | null): void {
  set(failure, '')
  set(orgEditor, draft)
}

const open = (organisation: string, { kind, name }: OrgDefinition): Promise<void> =>
  attempt(async () => {
    const next = await plugin.request('orgDefinitionOpen', { organisation, kind, name })
    if (next.error === null) {
      const { content = '', version = null } = next
      set(orgEditor, { organisation, kind, name, content, version })
    }
    return next.error
  })

const toggle = (organisation: string, { kind, name, disabled }: OrgDefinition): Promise<void> =>
  attempt(async () => {
    const next = await plugin.request('orgDefinitionToggle', {
      organisation,
      kind,
      name,
      disabled: !disabled
    })
    await loadOrgDefinitions()
    return next.error
  })

const save = (draft: Draft): Promise<void> =>
  attempt(async () => {
    const next = await plugin.request('orgDefinitionSave', draft)
    if (next.error === null) {
      set(orgEditor, null)
      await loadOrgDefinitions()
    }
    return next.error
  })

export function OrgSection() {
  const data = read(list)
  // Without an engine there is no organisation to manage.
  if (!data || (!data.organisation && !data.error)) {
    return null
  }
  const { organisation, definitions } = data
  const create = (kind: DefinitionKind): void => {
    if (organisation) {
      edit({ organisation, kind, name: '', content: template(kind), version: null })
    }
  }
  return (
    <Stack gap="md">
      <Heading level={3}>Organisation</Heading>
      <Text muted size="sm">
        {`Shared by everyone in ${organisation ?? 'this organisation'}. Owners and admins can change them.`}
      </Text>
      {data.error ? <Callout tone="danger" title={data.error} /> : null}
      {read(failure) ? <Callout tone="danger" title={read(failure)} /> : null}
      {organisation ? (
        <Row gap="sm" wrap>
          <Button size="sm" variant="outline" onPress={() => create('agent')}>
            New organisation agent
          </Button>
          <Button size="sm" variant="outline" onPress={() => create('skill')}>
            New organisation skill
          </Button>
        </Row>
      ) : null}
      {organisation && definitions.length === 0 ? (
        <Text muted size="sm">
          No organisation agents or skills yet.
        </Text>
      ) : null}
      {organisation
        ? definitions.map((entry) => (
            <Card key={`${entry.kind}:${entry.name}`} title={entry.name} description={entry.description}>
              <Row justify="between" gap="sm" wrap>
                <Row gap="sm">
                  <Badge>{entry.kind}</Badge>
                  {entry.disabled ? <Badge tone="warning">Disabled</Badge> : null}
                  <Text muted size="sm">{`Version ${entry.version}`}</Text>
                </Row>
                <Row gap="sm">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={read(busy)}
                    onPress={() => void open(organisation, entry)}
                  >
                    Edit
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={read(busy)}
                    onPress={() => void toggle(organisation, entry)}
                  >
                    {entry.disabled ? 'Enable' : 'Disable'}
                  </Button>
                </Row>
              </Row>
            </Card>
          ))
        : null}
    </Stack>
  )
}

export function OrgDefinitionEditor() {
  const draft = read(orgEditor)
  if (!draft) {
    return null
  }
  const change = (next: Partial<Draft>): void =>
    update(orgEditor, (current) => (current ? { ...current, ...next } : current))
  const isNew = draft.version === null
  return (
    <Stack gap="md">
      <Heading>{isNew ? `New organisation ${draft.kind}` : draft.name}</Heading>
      <Text muted size="sm">{`Saved for everyone in ${draft.organisation}.`}</Text>
      {isNew ? (
        <Input
          label="Name"
          placeholder="code-reviewer"
          maxLength={64}
          value={draft.name}
          onChange={(name) => change({ name })}
        />
      ) : null}
      <Textarea
        label="Contents"
        rows={18}
        value={draft.content}
        onChange={(content) => change({ content })}
      />
      {read(failure) ? <Callout tone="danger" title={read(failure)} /> : null}
      <Row gap="sm">
        <Button size="sm" disabled={read(busy) || !draft.name} onPress={() => void save(draft)}>
          Save
        </Button>
        <Button size="sm" variant="ghost" onPress={() => edit(null)}>
          Cancel
        </Button>
      </Row>
    </Stack>
  )
}
