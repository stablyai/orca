import {
  atom,
  Badge,
  Box,
  Button,
  Heading,
  Link,
  Markdown,
  plugin,
  read,
  RelativeTime,
  Row,
  set,
  Stack,
  Text
} from 'orca'
import type { TicketDetail, TicketDetailResult } from './detail-protocol'
import { TicketActions } from './worker-controls'

// The catalog has no sheet, so the drawer takes the panel's place while a ticket is open.
type Open = { id: string; result: TicketDetailResult | null }

const open = atom<Open | null>(null)

export function openTicketId(): string | null {
  return read(open)?.id ?? null
}

export function closeTicket(): void {
  set(open, null)
}

export async function openTicket(id: string): Promise<void> {
  set(open, { id, result: null })
  let result: TicketDetailResult
  try {
    result = await plugin.request('ticket', { id })
  } catch {
    result = { ticket: null, error: 'The plugin worker did not answer' }
  }
  // A slow answer must not reopen a closed drawer or replace a newer ticket.
  if (read(open)?.id === id) {
    set(open, { id, result })
  }
}

function PullRequests({ prs }: { prs: TicketDetail['prs'] }) {
  if (prs.length === 0) {
    return <Text muted>No pull requests</Text>
  }
  return (
    <Stack gap="xs">
      {prs.map((pr) => (
        <Row key={pr.href ?? pr.label} wrap gap="sm">
          {pr.href ? <Link href={pr.href}>{pr.href}</Link> : <Text size="sm">{pr.label}</Text>}
          {pr.status ? <Badge>{pr.status}</Badge> : <Text size="xs" muted>Status not recorded</Text>}
        </Row>
      ))}
    </Stack>
  )
}

function Events({ ticket }: { ticket: TicketDetail }) {
  if (ticket.events.length === 0) {
    return <Text muted>No events</Text>
  }
  return (
    <Stack gap="xs">
      {ticket.truncated ? (
        <Text size="xs" muted>{`Showing the latest ${ticket.events.length} events`}</Text>
      ) : null}
      {ticket.events.map((event) => (
        <Box key={event.id} border radius="md" padding="sm" gap="xs">
          <Row justify="between" wrap gap="xs">
            <Row wrap gap="xs">
              <Text size="sm" weight="semibold">
                {event.kind || 'event'}
              </Text>
              {event.cmd ? <Badge>{event.cmd}</Badge> : null}
              {event.by ? (
                <Text size="xs" muted>
                  {event.by}
                </Text>
              ) : null}
            </Row>
            {event.at ? <RelativeTime at={event.at} muted /> : null}
          </Row>
          {event.text ? <Text size="sm">{event.text}</Text> : null}
        </Box>
      ))}
    </Stack>
  )
}

function Body({ ticket }: { ticket: TicketDetail }) {
  return (
    <Stack gap="md">
      <Stack gap="xs">
        {ticket.title ? <Text weight="semibold">{ticket.title}</Text> : null}
        <Row wrap gap="sm">
          {ticket.workflow ? <Badge>{ticket.workflow}</Badge> : null}
          {ticket.phase ? <Text size="xs" muted>{`Phase: ${ticket.phase}`}</Text> : null}
        </Row>
      </Stack>
      <Stack gap="xs">
        <Heading level={3}>Spec summary</Heading>
        {ticket.spec ? <Markdown content={ticket.spec} /> : <Text muted>No spec summary</Text>}
      </Stack>
      <Stack gap="xs">
        <Heading level={3}>Pull requests</Heading>
        <PullRequests prs={ticket.prs} />
      </Stack>
      <Stack gap="xs">
        <Heading level={3}>Assigned agent</Heading>
        {ticket.worker ? <Text size="sm">{ticket.worker}</Text> : <Text muted>Unassigned</Text>}
      </Stack>
      <Stack gap="xs">
        <Heading level={3}>Events</Heading>
        <Events ticket={ticket} />
      </Stack>
    </Stack>
  )
}

export function TicketDrawer() {
  const current = read(open)
  if (!current) {
    return null
  }
  const { id, result } = current
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>{id}</Heading>
        <Row gap="xs">
          <Button variant="ghost" onPress={() => void openTicket(id)}>
            Refresh
          </Button>
          <Button onPress={() => set(open, null)}>Close</Button>
        </Row>
      </Row>
      {result === null ? <Text muted>Loading ticket</Text> : null}
      {result?.error ? <Text muted>{result.error}</Text> : null}
      {result?.sample ? (
        <Row justify="start">
          <Badge>Sample data</Badge>
        </Row>
      ) : null}
      {result?.ticket ? <TicketActions ticketId={id} /> : null}
      {result?.ticket ? <Body ticket={result.ticket} /> : null}
    </Stack>
  )
}
