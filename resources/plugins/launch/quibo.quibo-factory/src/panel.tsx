import {
  atom,
  Badge,
  Box,
  Button,
  Grid,
  Heading,
  Input,
  Link,
  List,
  ListItem,
  plugin,
  read,
  Row,
  Select,
  set,
  Stack,
  Text
} from 'orca'
import { OrgSwitcher, watchOrgSwitcher } from './org-switcher'
import { watchOrganisation } from './org-switch'
import { COLUMNS } from './columns'
import { createMatcher, NO_FILTERS, options, STATUSES, type Filters } from './filters'
import type { MachineLabels } from './machine-labels-protocol'
import type { Board, TicketCard } from './protocol'
import { startLiveReload } from './live-reload'
import { closeNewTicket, NewTicket, newTicketOpen, openNewTicket } from './new-ticket'
import { SampleNotice } from './sample-notice'
import { openTicket, closeTicket, openTicketId, TicketDrawer } from './ticket-detail'
import { forgetTicketActions, watchTicketActions } from './worker-controls'
import { OutageBanner, watchOutage } from './outage-banner'
import { WatchButton } from './watch-button'
import { openWorktree, WorktreeButton } from './worktree-button'

const POLL_MS = 10_000
// Keeps the rendered tree small; a column says how many it left out.
const VISIBLE_CARDS = 25

// `organisation` is the one the cards were read from, so Watch cannot act on another.
const board = atom<(Board & { organisation: string }) | null>(null)
const machines = atom<MachineLabels | null>(null)
const filters = atom<Filters>(NO_FILTERS)

function narrow(change: Partial<Filters>): void {
  set(filters, { ...read(filters), ...change })
}

async function loadMachines(): Promise<void> {
  try {
    set(machines, await plugin.request('machine-labels', null))
  } catch {
    set(machines, null)
  }
}

async function load(): Promise<void> {
  void loadMachines()
  let organisation = ''
  try {
    // Read first: a switch during the load then leaves a stale value, which is refused.
    organisation = await plugin.request('organisation', null)
    set(board, { ...(await plugin.request('tickets', null)), organisation })
  } catch {
    const error = 'The plugin worker did not answer'
    set(board, { columns: null, unmapped: [], error, organisation })
  }
}

export function setup(): void {
  watchOrgSwitcher()
  watchOrganisation(() => {
    closeNewTicket()
    closeTicket()
    forgetTicketActions()
    set(board, null)
    set(filters, NO_FILTERS)
    return load()
  })
  watchOutage(load)
  watchTicketActions(() => [openTicketId()])
  void load()
  startLiveReload(load, () => plugin.request('tickets-revision', null), POLL_MS)
}

// A review card goes straight to its diff; without a workspace it still opens the ticket.
async function reviewTicket(id: string): Promise<void> {
  const { status } = await openWorktree(id, true)
  if (status === 'none') {
    await openTicket(id)
  }
}

type CardProps = {
  card: TicketCard
  organisation: string
  showPhase?: boolean
  review?: boolean
}

function Card({ card, organisation, showPhase, review }: CardProps) {
  const { pr } = card
  const { labels, here } = read(machines) ?? {}
  const machine = labels ? (labels[card.id] ?? (card.worker ? here : 'Not assigned')) : null
  return (
    <Box border radius="md" padding="xs" gap="xs" background="card">
      <List label={card.id}>
        <ListItem onPress={() => void (review ? reviewTicket : openTicket)(card.id)}>
          <Row justify="between" wrap gap="xs">
            <Text size="sm" weight="semibold">
              {card.id}
            </Text>
            {card.workflow ? <Badge>{card.workflow}</Badge> : null}
          </Row>
          {card.autoClose === null && !machine ? null : (
            <Row justify="start" wrap gap="xs">
              {machine ? <Badge>{machine}</Badge> : null}
              {card.autoClose === null ? null : (
                <Badge>{card.autoClose ? 'Auto close' : 'Manual close'}</Badge>
              )}
            </Row>
          )}
          {card.title ? <Text size="sm">{card.title}</Text> : null}
          {showPhase && card.phase ? <Text size="xs" muted>{`Phase: ${card.phase}`}</Text> : null}
          {card.worker || (pr && !pr.href) || card.usage ? (
            <Row wrap gap="sm">
              {card.worker ? (
                <Text size="xs" muted>
                  {card.worker}
                </Text>
              ) : null}
              {pr && !pr.href ? (
                <Text size="xs" muted>
                  {pr.label}
                </Text>
              ) : null}
              {card.usage ? <Badge>{card.usage}</Badge> : null}
            </Row>
          ) : null}
        </ListItem>
      </List>
      {pr?.href || card.morePrs > 0 ? (
        <Row wrap gap="sm" justify="start">
          {pr?.href ? <Link href={pr.href}>{pr.label}</Link> : null}
          {card.morePrs > 0 ? <Text size="xs" muted>{`+${card.morePrs}`}</Text> : null}
        </Row>
      ) : null}
      <WorktreeButton id={card.id} reveal={review} />
      {labels?.[card.id] && labels[card.id] !== 'cloud' && labels[card.id] !== here ? (
        <WatchButton id={card.id} organisation={organisation} />
      ) : null}
    </Box>
  )
}

type ColumnProps = Omit<CardProps, 'card'> & { title: string; cards: TicketCard[] }

function Column({ title, cards, organisation, showPhase, review }: ColumnProps) {
  return (
    <Stack gap="xs">
      <Row justify="between">
        <Text>{title}</Text>
        <Badge>{cards.length}</Badge>
      </Row>
      {cards.length === 0 ? <Text muted>No tickets</Text> : null}
      {cards.length > 0 ? (
        <Grid minItemWidth="lg" gap="xs">
          {cards.slice(0, VISIBLE_CARDS).map((card) => (
            <Card
              key={card.id}
              card={card}
              organisation={organisation}
              showPhase={showPhase}
              review={review}
            />
          ))}
        </Grid>
      ) : null}
      {cards.length > VISIBLE_CARDS ? (
        <Text muted>{`${cards.length - VISIBLE_CARDS} more`}</Text>
      ) : null}
    </Stack>
  )
}

type ColumnsProps = {
  columns: NonNullable<Board['columns']>
  unmapped: TicketCard[]
  labels: Board['statusLabels']
  organisation: string
}

function FilterBar({ cards, labels }: { cards: TicketCard[]; labels: Board['statusLabels'] }) {
  const current = read(filters)
  const statuses = [
    { value: 'all', label: 'All' },
    { value: 'active', label: 'Active' },
    { value: 'needs-human', label: labels?.needsHuman ?? 'Needs human' },
    ...(labels?.canary ? [{ value: 'canary', label: labels.canary }] : [])
  ]
  return (
    <Row wrap gap="xs">
      <Input
        label="Search tickets"
        labelHidden
        type="search"
        placeholder="Search tickets"
        value={current.search}
        onChange={(search) => narrow({ search })}
      />
      <Select
        label="Workflow"
        labelHidden
        value={current.workflow}
        options={options(
          'All workflows',
          cards.map((card) => card.workflow)
        )}
        onChange={(workflow) => narrow({ workflow })}
      />
      <Select
        label="Owner"
        labelHidden
        value={current.owner}
        options={options(
          'All owners',
          cards.map((card) => card.worker)
        )}
        onChange={(owner) => narrow({ owner })}
      />
      <Select
        label="Status"
        labelHidden
        value={current.status}
        options={statuses}
        onChange={(status) => narrow({ status: STATUSES.find((s) => s === status) ?? 'all' })}
      />
    </Row>
  )
}

function Columns({ columns, unmapped, labels, organisation }: ColumnsProps) {
  const cards = [...COLUMNS.flatMap((column) => columns[column.id]), ...unmapped]
  const current = read(filters)
  const matches = createMatcher(current, new Set(columns.done))
  const shown = cards.filter(matches).length
  const other = unmapped.filter(matches)
  return (
    <Stack gap="md">
      <FilterBar cards={cards} labels={labels} />
      {shown < cards.length ? (
        <Row gap="sm">
          <Text size="xs" muted>{`${shown} of ${cards.length} tickets`}</Text>
          <Button variant="ghost" onPress={() => set(filters, NO_FILTERS)}>
            Clear filters
          </Button>
        </Row>
      ) : null}
      {COLUMNS.map((column) => (
        <Column
          key={column.id}
          title={column.title}
          organisation={organisation}
          cards={columns[column.id].filter(matches)}
          review={column.id === 'review'}
        />
      ))}
      {other.length ? (
        <Column title="Other phases" cards={other} organisation={organisation} showPhase />
      ) : null}
    </Stack>
  )
}

export default function Panel() {
  const current = read(board)
  if (openTicketId() !== null) {
    return <TicketDrawer />
  }
  return (
    <Stack gap="md">
      <OrgSwitcher />
      <Row justify="between">
        <Heading>Kanban</Heading>
        <Row gap="xs">
          <Button onPress={() => void openNewTicket()}>+ New ticket</Button>
          <Button onPress={() => void load()}>Refresh</Button>
        </Row>
      </Row>
      <Text size="xs" muted>
        Factory tickets from the Quibo engine. External tasks (GitHub, Linear and others) are separate.
      </Text>
      <OutageBanner />
      {newTicketOpen() ? <NewTicket created={load} /> : null}
      {current === null ? <Text muted>Loading tickets</Text> : null}
      {current?.error ? <Text muted>{current.error}</Text> : null}
      <SampleNotice sample={current?.sample} error={current?.error} reload={load} />
      {current?.columns ? (
        <Columns
          columns={current.columns}
          unmapped={current.unmapped}
          labels={current.statusLabels}
          organisation={current.organisation}
        />
      ) : null}
    </Stack>
  )
}
