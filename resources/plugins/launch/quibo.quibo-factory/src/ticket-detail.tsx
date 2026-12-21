import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Heading,
  Link,
  Markdown,
  plugin,
  read,
  RelativeTime,
  Row,
  set,
  Stack,
  Tab,
  Tabs,
  Text
} from 'orca'
import type { TicketDetail, TicketDetailResult } from './detail-protocol'
import { TicketActions } from './worker-controls'
import { WorktreeButton } from './worktree-button'

// The ticket page takes the panel's place while a ticket is open.
type Open = { id: string; result: TicketDetailResult | null }

const open = atom<Open | null>(null)
const tabAtom = atom<string>('overview')
const copiedAtom = atom<string | null>(null)

export function openTicketId(): string | null {
  return read(open)?.id ?? null
}

export function closeTicket(): void {
  set(open, null)
}

/** Updates the open page in place, so an approval or launch shows without a loading flash. */
export async function refreshTicket(): Promise<void> {
  const id = openTicketId()
  if (id === null || !read(open)?.result) {
    return
  }
  const result = await plugin.request('ticket', { id }).catch(() => null)
  if (result?.ticket && read(open)?.id === id) {
    set(open, { id, result })
  }
}

export async function openTicket(id: string): Promise<void> {
  if (read(open)?.id !== id) {
    set(tabAtom, 'overview')
  }
  set(open, { id, result: null })
  let result: TicketDetailResult
  try {
    result = await plugin.request('ticket', { id })
  } catch {
    result = { ticket: null, error: 'The plugin worker did not answer' }
  }
  // A slow answer must not reopen a closed page or replace a newer ticket.
  if (read(open)?.id === id) {
    set(open, { id, result })
  }
}

function PullRequests({ prs }: { prs: TicketDetail['prs'] }) {
  if (prs.length === 0) {
    return <Text muted>No pull request recorded</Text>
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

const CI = {
  passing: { label: 'Checks passing', tone: 'success' },
  failing: { label: 'Checks failing', tone: 'danger' },
  pending: { label: 'Checks running', tone: 'warning' }
} as const

const REVIEW = {
  approved: { label: 'Review approved', tone: 'success' },
  changes: { label: 'Changes requested', tone: 'danger' },
  pending: { label: 'Review pending', tone: 'warning' }
} as const

// Per-PR states are listed under Pull request; this is their summary.
function Checks({ ticket }: { ticket: TicketDetail }) {
  const { ci = null, review = null, merged = false } = ticket.pipeline ?? {}
  if (!ci && !review && !merged) {
    return <Text muted>No CI or test results recorded</Text>
  }
  return (
    <Row justify="start" wrap gap="xs">
      {ci ? <Badge tone={CI[ci].tone}>{CI[ci].label}</Badge> : <Text size="xs" muted>CI status not recorded</Text>}
      {review ? <Badge tone={REVIEW[review].tone}>{REVIEW[review].label}</Badge> : null}
      {merged ? <Badge tone="success">Merged</Badge> : null}
    </Row>
  )
}

function Events({ ticket }: { ticket: TicketDetail }) {
  if (ticket.events.length === 0) {
    return <Text muted>No agent activity recorded</Text>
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

function Runs({ runs }: { runs: TicketDetail['runs'] }) {
  if (runs.length === 0) {
    return <Text muted>No runs recorded</Text>
  }
  return (
    <Stack gap="xs">
      {runs.map((run) => (
        <Row key={`${run.claimNumber}-${run.startedAt}`} justify="between" wrap gap="xs">
          <Row wrap gap="xs">
            <Text size="sm" weight="semibold">
              {run.claimNumber === null ? 'Run' : `Run ${run.claimNumber}`}
            </Text>
            <Badge>{run.machine || 'Unknown machine'}</Badge>
            {run.startedAt ? <RelativeTime at={run.startedAt} muted /> : null}
          </Row>
          <Text size="xs" muted>
            {run.endedAt === null ? 'running' : `${durationSeconds(run.startedAt, run.endedAt)}s`}
          </Text>
        </Row>
      ))}
    </Stack>
  )
}

function durationSeconds(from: number, to: number): number {
  return Math.max(0, Math.round((to - from) / 1000))
}

function Trace({ ticket }: { ticket: TicketDetail }) {
  const steps = ticket.events.filter((event) => event.at > 0)
  if (ticket.runs.length === 0 && steps.length === 0) {
    return <Text muted>No runs or agent activity recorded</Text>
  }
  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Heading level={3}>Runs</Heading>
        <Runs runs={ticket.runs} />
      </Stack>
      {steps.length > 0 ? (
        <Stack gap="xs">
          <Heading level={3}>Steps</Heading>
          {steps.map((event, index) => {
            const next = steps[index + 1]
            const seconds = next ? durationSeconds(event.at, next.at) : null
            return (
              <Row key={event.id} justify="between" wrap gap="xs">
                <Text size="sm">
                  {[event.kind || 'event', event.cmd, event.by].filter(Boolean).join(' · ')}
                </Text>
                <Text size="xs" muted>
                  {seconds === null ? 'latest' : `${seconds}s`}
                </Text>
              </Row>
            )
          })}
        </Stack>
      ) : null}
    </Stack>
  )
}

function Tabbed({ ticket }: { ticket: TicketDetail }) {
  const tab = read(tabAtom)
  return (
    <Tabs label="Ticket" value={tab} onChange={(value) => set(tabAtom, value)}>
      <Tab value="overview" label="Overview">
        {tab === 'overview' ? <Body ticket={ticket} /> : null}
      </Tab>
      <Tab value="timeline" label="Timeline">
        {tab === 'timeline' ? <Events ticket={ticket} /> : null}
      </Tab>
      <Tab value="trace" label="Trace">
        {tab === 'trace' ? <Trace ticket={ticket} /> : null}
      </Tab>
    </Tabs>
  )
}

function Branch({ branch }: { branch: string }) {
  const copied = read(copiedAtom) === branch
  return (
    <Row wrap gap="xs" justify="start">
      <Button
        variant="ghost"
        icon="copy"
        onPress={() => {
          set(copiedAtom, branch)
          void navigator.clipboard?.writeText(branch).catch(() => set(copiedAtom, null))
        }}
      >
        {branch}
      </Button>
      {copied ? <Text size="xs" muted>Branch copied</Text> : null}
    </Row>
  )
}

function SyncConflict({ conflict }: { conflict: NonNullable<TicketDetail['conflict']> }) {
  const claim = conflict.claimNumber === null ? 'Another machine' : `Run ${conflict.claimNumber}`
  const outcome =
    conflict.kept && conflict.rejected
      ? ` The ticket kept ${conflict.kept}; the offline run's ${conflict.rejected} was set aside.`
      : ''
  return (
    <Callout tone="warning" title="Sync conflict">
      <Stack gap="xs">
        <Text size="sm">
          {`${claim} claimed this ticket while another machine worked on it offline.${outcome} Check the work of both, then keep the result or run the ticket again.`}
        </Text>
        {conflict.at ? <RelativeTime at={conflict.at} muted /> : null}
      </Stack>
    </Callout>
  )
}

function Body({ ticket }: { ticket: TicketDetail }) {
  // The engine's pending approval is the spec's only while the ticket is in its spec phase.
  const approveLabel = /spec/i.test(ticket.phase) ? 'Approve spec' : 'Approve'
  return (
    <Stack gap="md">
      <Stack gap="xs">
        {ticket.title ? <Text weight="semibold">{ticket.title}</Text> : null}
        <Row justify="start" wrap gap="sm">
          {ticket.workflow ? <Badge>{ticket.workflow}</Badge> : null}
          {ticket.phase ? <Text size="xs" muted>{`Phase: ${ticket.phase}`}</Text> : null}
          <Text size="xs" muted>{`Agent: ${ticket.worker || 'Unassigned'}`}</Text>
        </Row>
      </Stack>
      {ticket.conflict ? <SyncConflict conflict={ticket.conflict} /> : null}
      {ticket.reason && !ticket.conflict ? (
        <Text size="sm" tone="warning">
          {ticket.reason}
        </Text>
      ) : null}
      <WorktreeButton id={ticket.id} />
      {ticket.branch ? <Branch branch={ticket.branch} /> : null}
      <Stack gap="xs">
        <Heading level={3}>Spec</Heading>
        {ticket.spec ? <Markdown content={ticket.spec} /> : <Text muted>No spec recorded</Text>}
        <TicketActions ticketId={ticket.id} approveLabel={approveLabel} />
      </Stack>
      <Stack gap="xs">
        <Heading level={3}>Pull request</Heading>
        <PullRequests prs={ticket.prs} />
      </Stack>
      <Stack gap="xs">
        <Heading level={3}>CI and tests</Heading>
        <Checks ticket={ticket} />
      </Stack>
    </Stack>
  )
}

export function TicketPage() {
  const current = read(open)
  if (!current) {
    return null
  }
  const { id, result } = current
  return (
    <Box maxWidth={960} gap="md">
      <Row justify="between" wrap gap="xs">
        <Row justify="start" gap="sm">
          <Button variant="ghost" onPress={closeTicket}>
            Back
          </Button>
          <Heading>{id}</Heading>
        </Row>
        <Button variant="ghost" onPress={() => void openTicket(id)}>
          Refresh
        </Button>
      </Row>
      {result === null ? <Text muted>Loading ticket</Text> : null}
      {result?.error ? <Text muted>{result.error}</Text> : null}
      {result?.sample ? (
        <Row justify="start">
          <Badge>Sample data</Badge>
        </Row>
      ) : null}
      {result?.ticket ? <Tabbed ticket={result.ticket} /> : null}
    </Box>
  )
}
