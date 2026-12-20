import { atom, Badge, Button, Card, Heading, plugin, read, Row, set, Stack, Text } from 'orca'
import { OrgSwitcher, watchOrgSwitcher } from './org-switcher'
import type { Component, Health, HealthStatus } from './health-protocol'
import { OutageBanner, watchOutage } from './outage-banner'

const POLL_MS = 5000

const TONES = {
  ok: 'success',
  degraded: 'warning',
  down: 'danger'
} as const satisfies Record<HealthStatus, string>

const health = atom<Health | null>(null)
let loading = false

async function load(): Promise<void> {
  // A slow host must not stack requests.
  if (loading) {
    return
  }
  loading = true
  try {
    set(health, await plugin.request('health', null))
  } catch {
    set(health, { project: null, components: [], error: 'The plugin worker did not answer' })
  } finally {
    loading = false
  }
}

// Hidden component panels are closed, which ends the polling.
export function setup(): void {
  watchOrgSwitcher()
  watchOutage()
  void load()
  setInterval(() => void load(), POLL_MS)
}

function ComponentCard({ component }: { component: Component }) {
  const { status, latencyMs, detail, beatAt } = component
  const beat =
    beatAt === undefined ? null : `last beat ${new Date(beatAt).toLocaleTimeString()}`
  const meta = [latencyMs === undefined ? null : `${latencyMs} ms`, detail, beat]
    .filter(Boolean)
    .join(' · ')
  return (
    <Card>
      <Stack gap="xs">
        <Row justify="between">
          <Row gap="xs">
            <Text tone={TONES[status]}>●</Text>
            <Text truncate>{component.component}</Text>
          </Row>
          <Badge>{status}</Badge>
        </Row>
        {meta ? (
          <Text muted size="sm">
            {meta}
          </Text>
        ) : null}
      </Stack>
    </Card>
  )
}

export default function Panel() {
  const current = read(health)
  const components = current?.components ?? []
  const healthy = components.filter((entry) => entry.status === 'ok').length
  return (
    <Stack gap="md">
      <OrgSwitcher />
      <Row justify="between">
        <Heading>Health</Heading>
        {components.length > 0 ? <Badge>{`${healthy}/${components.length} ok`}</Badge> : null}
      </Row>
      <OutageBanner />
      {current?.project ? <Text muted>{current.project}</Text> : null}
      {current === null ? <Text muted>Checking health</Text> : null}
      {current?.error ? <Text tone="danger">{current.error}</Text> : null}
      {current && !current.error && !current.project ? (
        <Text muted>No local hub selected. Pick one in the Local hubs panel.</Text>
      ) : null}
      {current?.project && components.length === 0 ? (
        <Text muted>This project configures no Postgres, MCP server or heartbeats</Text>
      ) : null}
      {components.map((entry) => (
        <ComponentCard key={entry.component} component={entry} />
      ))}
      <Button icon="refresh" onPress={() => void load()}>
        Check now
      </Button>
    </Stack>
  )
}
