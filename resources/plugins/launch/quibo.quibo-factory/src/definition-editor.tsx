import { atom, Button, Callout, Card, Heading, Input, plugin, read, Row, set, Stack, Text, Textarea, update } from 'orca'
import type { AgentOverview, DefinitionKind, DefinitionTarget } from './agents-protocol'

type Draft = DefinitionTarget & {
  /** Null until the file exists. */
  path: string | null
  name: string
  content: string
  version: string
}

export const editor = atom<Draft | null>(null)
const failure = atom('')
const busy = atom(false)

export const template = (kind: DefinitionKind): string =>
  `---\nname: \ndescription: \n---\n\nDescribe what this ${kind} does.\n`

export function newDefinition(key: string, kind: DefinitionKind): void {
  set(failure, '')
  set(editor, { key, kind, path: null, name: '', content: template(kind), version: '' })
}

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

const open = (target: DefinitionTarget, path: string): Promise<void> =>
  attempt(async () => {
    const next = await plugin.request('definitionOpen', { ...target, path })
    if (next.error === null) {
      const { content = '', version = '' } = next
      set(editor, { ...target, path, name: path, content, version })
    }
    return next.error
  })

const toggle = (
  target: DefinitionTarget,
  path: string,
  enabled: boolean,
  onDone: () => void
): Promise<void> =>
  attempt(async () => {
    const next = await plugin.request('definitionToggle', { ...target, path, enabled })
    if (next.error === null) {
      onDone()
    }
    return next.error
  })

const save = (draft: Draft, onDone: () => void): Promise<void> =>
  attempt(async () => {
    const { key, kind, path, name, content, version } = draft
    const next =
      path === null
        ? await plugin.request('definitionCreate', { key, kind, name, content })
        : await plugin.request('definitionSave', { key, kind, path, content, version })
    if (next.error === null) {
      set(editor, null)
      onDone()
    }
    return next.error
  })

export function DefinitionActions(props: {
  target: DefinitionTarget
  path: string
  onDone: () => void
}) {
  const { target, path, onDone } = props
  return (
    <Row gap="sm" wrap>
      <Button size="sm" variant="outline" disabled={read(busy)} onPress={() => void open(target, path)}>
        Edit
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={read(busy)}
        onPress={() => void toggle(target, path, false, onDone)}
      >
        Disable
      </Button>
    </Row>
  )
}

export function DisabledDefinitions({ data, onDone }: { data: AgentOverview; onDone: () => void }) {
  return (
    <Stack gap="sm">
      {read(failure) ? <Callout tone="danger" title={read(failure)} /> : null}
      {data.disabled.length > 0 ? (
        <Card title="Disabled">
          <Stack gap="sm">
            {data.disabled.map((entry) => (
              <Row key={entry.path} justify="between" gap="sm" wrap>
                <Stack gap="xs">
                  <Text size="sm">{`${entry.name} (${entry.kind})`}</Text>
                  <Text muted size="sm">
                    {entry.path}
                  </Text>
                </Stack>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={read(busy)}
                  onPress={() =>
                    void toggle({ key: data.key, kind: entry.kind }, entry.path, true, onDone)
                  }
                >
                  Enable
                </Button>
              </Row>
            ))}
          </Stack>
        </Card>
      ) : null}
    </Stack>
  )
}

export function DefinitionEditor({ onDone }: { onDone: () => void }) {
  const draft = read(editor)
  if (!draft) {
    return null
  }
  const change = (next: Partial<Draft>): void =>
    update(editor, (current) => (current ? { ...current, ...next } : current))
  return (
    <Stack gap="md">
      <Heading>{draft.path === null ? `New ${draft.kind}` : draft.name}</Heading>
      {draft.path === null ? (
        <Input
          label="File name"
          placeholder="code-reviewer"
          maxLength={64}
          value={draft.name}
          onChange={(name) => change({ name })}
        />
      ) : null}
      <Textarea
        label="File contents"
        rows={18}
        value={draft.content}
        onChange={(content) => change({ content })}
      />
      {read(failure) ? <Callout tone="danger" title={read(failure)} /> : null}
      <Row gap="sm">
        <Button
          size="sm"
          disabled={read(busy) || (draft.path === null && !draft.name)}
          onPress={() => void save(draft, onDone)}
        >
          Save
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onPress={() => {
            set(failure, '')
            set(editor, null)
          }}
        >
          Cancel
        </Button>
      </Row>
    </Stack>
  )
}
