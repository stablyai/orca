import { atom, Badge, Button, Callout, Card, CodeView, EmptyState, Heading, Link, plugin, read, Row, set, Stack, Text } from 'orca'
import { OrgSwitcher, watchOrgSwitcher } from './org-switcher'
import { watchOrganisation } from './org-switch'
import type { AgentDetail, AgentFile, AgentMcpServer, AgentOverview } from './agents-protocol'
import {
  DefinitionActions,
  DefinitionEditor,
  DisabledDefinitions,
  editor,
  newDefinition
} from './definition-editor'
import {
  forgetOrgDefinitions,
  loadOrgDefinitions,
  orgEditor,
  OrgDefinitionEditor,
  OrgSection
} from './org-definitions'

const overview = atom<AgentOverview | null>(null)
const detail = atom<AgentDetail | null>(null)
const error = atom('')
const loading = atom(false)

async function load(): Promise<void> {
  void loadOrgDefinitions()
  if (read(loading)) {
    return
  }
  set(loading, true)
  try {
    const next = await plugin.request('agents', {})
    set(overview, next)
    set(error, next.error ?? '')
    const open = read(detail)
    if (open) {
      await show(open.path)
    }
  } catch (cause) {
    set(error, cause instanceof Error ? cause.message : String(cause))
  } finally {
    set(loading, false)
  }
}

async function show(path: string): Promise<void> {
  try {
    const next = await plugin.request('agentDetail', { path })
    set(detail, next.agent)
    set(error, next.error ?? '')
  } catch (cause) {
    set(error, cause instanceof Error ? cause.message : String(cause))
  }
}

function reload(): void {
  set(detail, null)
  void load()
}

export function setup(): void {
  watchOrgSwitcher()
  watchOrganisation(() => {
    set(overview, null)
    set(detail, null)
    forgetOrgDefinitions()
    return Promise.all([load(), loadOrgDefinitions()])
  })
  void load()
}

function FileRef({ file }: { file: AgentFile }) {
  return (
    <Row gap="sm" wrap>
      <Text muted size="sm">
        {file.path}
      </Text>
      {file.link ? <Link href={file.link}>Open on GitHub</Link> : null}
      {file.unreviewed ? <Badge tone="warning">Not yet reviewed</Badge> : null}
    </Row>
  )
}

function serverText(server: AgentMcpServer): string {
  const names = [...server.envKeys, ...server.headerKeys]
  const target = server.command ?? server.url ?? 'target hidden'
  const settings = names.length > 0 ? `. Settings (values hidden): ${names.join(', ')}` : ''
  return `${server.transport}: ${target}${settings}`
}

function Detail({ agent }: { agent: AgentDetail }) {
  return (
    <Stack gap="md">
      <Row>
        <Button size="sm" variant="ghost" onPress={() => set(detail, null)}>
          Back to agents
        </Button>
      </Row>
      <Stack gap="xs">
        <Heading>{agent.name}</Heading>
        {agent.description ? <Text muted>{agent.description}</Text> : null}
        <FileRef file={agent} />
        <Text size="sm">{`Model: ${agent.model ?? 'inherited'}`}</Text>
      </Stack>
      <Card title="Tools">
        <Text size="sm">{agent.tools === null ? 'Inherits all tools' : agent.tools.join(', ') || 'None'}</Text>
      </Card>
      <Card title="Skills">
        <Stack gap="sm">
          {agent.skills.length === 0 ? <Text muted size="sm">None listed</Text> : null}
          {agent.skills.map((skill) => (
            <Stack key={skill.name} gap="xs">
              <Text size="sm">{skill.name}</Text>
              {skill.file ? <FileRef file={skill.file} /> : <Text muted size="sm">Not found in this project</Text>}
            </Stack>
          ))}
        </Stack>
      </Card>
      <Card title="MCP servers">
        <Stack gap="sm">
          {agent.mcpServers === null ? <Text size="sm">Inherits all servers</Text> : null}
          {agent.mcpServers?.length === 0 ? <Text muted size="sm">None</Text> : null}
          {agent.mcpServers?.map((entry) => (
            <Stack key={entry.name} gap="xs">
              <Text size="sm">{entry.name}</Text>
              <Text muted size="sm">
                {entry.server ? serverText(entry.server) : 'Not found in this project'}
              </Text>
            </Stack>
          ))}
        </Stack>
      </Card>
      <Stack gap="xs">
        <Heading level={3}>Prompt</Heading>
        <CodeView code={agent.prompt} language="markdown" />
        {agent.clipped ? <Text muted size="sm">Cut short. Open the file for the rest.</Text> : null}
      </Stack>
    </Stack>
  )
}

function Overview({ data }: { data: AgentOverview }) {
  return (
    <Stack gap="md">
      <Row gap="sm" wrap>
        <Button size="sm" variant="outline" onPress={() => newDefinition(data.key, 'agent')}>
          New agent
        </Button>
        <Button size="sm" variant="outline" onPress={() => newDefinition(data.key, 'skill')}>
          New skill
        </Button>
      </Row>
      {data.agents.length === 0 ? (
        <EmptyState title="No agents" description="This project has no agent definitions." />
      ) : null}
      {data.agents.map((agent) => (
        <Card key={agent.path} title={agent.name} description={agent.description}>
          <Stack gap="xs">
            <FileRef file={agent} />
            <Row justify="between" gap="sm" wrap>
              <Text muted size="sm">{`Model: ${agent.model ?? 'inherited'}`}</Text>
              <Row gap="sm" wrap>
                <Button size="sm" variant="outline" onPress={() => void show(agent.path)}>
                  View
                </Button>
                <DefinitionActions
                  target={{ key: data.key, kind: 'agent' }}
                  path={agent.path}
                  onDone={reload}
                />
              </Row>
            </Row>
          </Stack>
        </Card>
      ))}
      {data.skills.length > 0 ? (
        <Card title="Skills">
          <Stack gap="sm">
            {data.skills.map((skill) => (
              <Stack key={skill.path} gap="xs">
                <Text size="sm">{skill.name}</Text>
                <FileRef file={skill} />
                <DefinitionActions
                  target={{ key: data.key, kind: 'skill' }}
                  path={skill.path}
                  onDone={reload}
                />
              </Stack>
            ))}
          </Stack>
        </Card>
      ) : null}
      <DisabledDefinitions data={data} onDone={reload} />
      {data.mcpServers.length > 0 ? (
        <Card title="MCP servers">
          <Stack gap="sm">
            {data.mcpServers.map((server) => (
              <Stack key={`${server.path}:${server.name}`} gap="xs">
                <Text size="sm">{server.name}</Text>
                <Text muted size="sm">
                  {serverText(server)}
                </Text>
                <FileRef file={server} />
              </Stack>
            ))}
          </Stack>
        </Card>
      ) : null}
      {data.instructions.length > 0 ? (
        <Card title="Project instructions">
          <Stack gap="sm">
            {data.instructions.map((file) => (
              <FileRef key={file.path} file={file} />
            ))}
          </Stack>
        </Card>
      ) : null}
      {data.problems.map((problem) => (
        <Callout key={`${problem.path}:${problem.message}`} tone="warning" title={problem.path}>
          <Text size="sm">{problem.message}</Text>
        </Callout>
      ))}
    </Stack>
  )
}

export default function Panel() {
  if (read(orgEditor)) {
    return <OrgDefinitionEditor />
  }
  const data = read(overview)
  const agent = read(detail)
  return (
    <Stack gap="md">
      <OrgSwitcher />
      <Row justify="between" gap="sm" wrap>
        <Heading>{data?.project ?? 'Agents'}</Heading>
        <Button size="sm" variant="outline" disabled={read(loading)} onPress={() => void load()}>
          Refresh
        </Button>
      </Row>
      <Text muted size="sm">
        Files in this project on this computer, not shared by the organisation. Commit and open a pull
        request to share a change.
        {data?.base ? ` Review state compares with ${data.base}.` : ''}
      </Text>
      {read(error) ? <Callout tone="danger" title={read(error)} /> : null}
      {!data ? <Text muted>Loading</Text> : null}
      {data && !data.project && !data.error ? (
        <EmptyState title="No local hub selected" description="Pick a hub in the Local hubs panel." />
      ) : null}
      {read(editor) ? <DefinitionEditor onDone={reload} /> : null}
      {!read(editor) && agent ? <Detail agent={agent} /> : null}
      {!read(editor) && !agent && data?.project ? <Overview data={data} /> : null}
      {!read(editor) && !agent ? <OrgSection /> : null}
    </Stack>
  )
}
