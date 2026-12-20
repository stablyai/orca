import { atom, Badge, Button, Card, Heading, plugin, read, Row, set, Stack, Text } from 'orca'
import { OrgSwitcher, watchOrgSwitcher } from './org-switcher'
import { pathTail } from './path-tail'
import type { Projects } from './projects-protocol'

const POLL_MS = 5000

const projects = atom<Projects | null>(null)
const switching = atom(false)
const switchError = atom<string | null>(null)

async function load(): Promise<void> {
  try {
    set(projects, await plugin.request('projects', null))
  } catch {
    set(projects, { projects: [], active: '', error: 'The plugin worker did not answer' })
  }
}

async function switchTo(id: string): Promise<void> {
  set(switching, true)
  try {
    set(switchError, (await plugin.request('switchProject', { id })).error)
    await load()
  } catch {
    set(switchError, 'The plugin worker did not answer')
  } finally {
    set(switching, false)
  }
}

// Hidden component panels are closed, which ends the polling.
export function setup(): void {
  watchOrgSwitcher()
  void load()
  setInterval(() => void load(), POLL_MS)
}

function ProjectCard({ id, name, path }: { id: string; name: string; path: string }) {
  const active = read(projects)?.active === id
  return (
    <Card>
      <Stack gap="xs">
        <Row justify="between">
          <Text truncate>{name}</Text>
          {active ? <Badge>Active</Badge> : null}
        </Row>
        <Text muted size="sm">
          {path}
        </Text>
        <Button disabled={read(switching)} onPress={() => void switchTo(id)}>
          {active ? 'Reload' : 'Switch'}
        </Button>
      </Stack>
    </Card>
  )
}

export default function Panel() {
  const current = read(projects)
  const failed = read(switchError)
  return (
    <Stack gap="md">
      <OrgSwitcher />
      <Heading>Local hubs</Heading>
      {current === null ? <Text muted>Loading local hubs</Text> : null}
      {current?.error ? <Text tone="danger">{current.error}</Text> : null}
      {failed ? <Text tone="danger">{failed}</Text> : null}
      {current && current.projects.length === 0 ? (
        <Text muted>No local hubs. Add hub folders in the Local hubs setting of this plugin.</Text>
      ) : null}
      {current?.projects.map((entry) => (
        <ProjectCard key={entry.id} id={entry.id} name={entry.name} path={pathTail(entry.id)} />
      ))}
      {current ? (
        <ProjectCard id="" name="Plugin settings" path="Database env file or Keychain entry" />
      ) : null}
    </Stack>
  )
}
