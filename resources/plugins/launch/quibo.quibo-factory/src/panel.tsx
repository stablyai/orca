import {
  atom,
  Badge,
  Box,
  Button,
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
import { watchOrganisation } from './org-switch'
import { COLUMNS, type ColumnId } from './columns'
import { createMatcher, NO_FILTERS, options, STATUSES, type Filters } from './filters'
import type { MachineLabels } from './machine-labels-protocol'
import type { Board, TicketCard } from './protocol'
import { startLiveReload } from './live-reload'
import { closeNewTicket, NewTicket, newTicketOpen, openNewTicket } from './new-ticket'
import { SampleNotice } from './sample-notice'
import { openTicket, closeTicket, openTicketId, refreshTicket, TicketPage } from './ticket-detail'
import {
  forgetTicketActions,
  loadTicketActions,
  ticketFailure,
  ticketMove,
  watchTicketActions
} from './worker-controls'
import { OutageBanner, watchOutage } from './outage-banner'
import { WatchButton } from './watch-button'
import { WorktreeButton } from './worktree-button'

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
  void refreshTicket()
  let organisation = ''
  try {
    // Read first: a switch during the load then leaves a stale value, which is refused.
    organisation = await plugin.request('organisation', null)
    const tickets = await plugin.request('tickets', null)
    set(board, { ...tickets, organisation })
    // Only the draggable columns need actions; an open ticket polls its own.
    const movable = [...(tickets.columns?.queued ?? []), ...(tickets.columns?.spec ?? [])]
    if (openTicketId() === null && movable.length) {
      void loadTicketActions(movable.map((card) => card.id))
    }
  } catch {
    const error = 'The plugin worker did not answer'
    set(board, { columns: null, unmapped: [], error, organisation })
  }
}

export function setup(): void {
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

type CardProps = {
  card: TicketCard
  organisation: string
  showPhase?: boolean
  review?: boolean
  draggable?: boolean
}

function Card({ card, organisation, showPhase, review, draggable }: CardProps) {
  const { pr } = card
  const { labels, here } = read(machines) ?? {}
  const machine = labels ? (labels[card.id] ?? (card.worker ? here : 'Not assigned')) : null
  return (
    <Box
      border
      radius="md"
      padding="xs"
      gap="xs"
      background="card"
      dragId={draggable ? card.id : undefined}
    >
      <List label={card.id}>
        <ListItem onPress={() => void openTicket(card.id)}>
          <Row justify="between" wrap gap="xs">
            <Text size="sm" weight="semibold">
              {card.id}
            </Text>
            {card.workflow ? <Badge>{card.workflow}</Badge> : null}
          </Row>
          {card.autoClose === null && !machine && !card.syncConflict ? null : (
            <Row justify="start" wrap gap="xs">
              {card.syncConflict ? <Badge tone="warning">Sync conflict</Badge> : null}
              {machine ? <Badge>{machine}</Badge> : null}
              {card.autoClose === null ? null : (
                <Badge>{card.autoClose ? 'Auto close' : 'Manual close'}</Badge>
              )}
            </Row>
          )}
          {card.title ? <Text size="sm">{card.title}</Text> : null}
          {card.reason ? (
            <Text size="xs" tone="warning">
              {card.reason}
            </Text>
          ) : null}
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
      {/* paddingX lines the link up with the card text above. */}
      {pr?.href || card.morePrs > 0 ? (
        <Box direction="row" wrap gap="sm" paddingX="sm">
          {pr?.href ? <Link href={pr.href}>{pr.label}</Link> : null}
          {card.morePrs > 0 ? <Text size="xs" muted>{`+${card.morePrs}`}</Text> : null}
        </Box>
      ) : null}
      <WorktreeButton id={card.id} reveal={review} />
      {labels?.[card.id] && labels[card.id] !== 'cloud' && labels[card.id] !== here ? (
        <WatchButton id={card.id} organisation={organisation} />
      ) : null}
    </Box>
  )
}

const COLUMN_WIDTH = 220

/** The engine move a card in this column can be dragged to make, if any. */
function moveOf(columnId: ColumnId | undefined, ticketId: string) {
  return columnId === 'queued' || columnId === 'spec' ? ticketMove(ticketId, columnId) : null
}

async function dropCard(columns: NonNullable<Board['columns']>, ticketId: string): Promise<void> {
  const from = COLUMNS.find((column) => columns[column.id].some((card) => card.id === ticketId))
  const move = moveOf(from?.id, ticketId)
  if (move) {
    await move()
    await load()
  }
}

type ColumnProps = Omit<CardProps, 'card' | 'draggable'> & {
  id?: ColumnId
  title: string
  cards: TicketCard[]
  dropAccepts?: string[]
  onDrop?: (ticketId: string) => void
  emptyText?: string
}

function Column({ id, title, cards, dropAccepts, onDrop, emptyText, ...card }: ColumnProps) {
  return (
    <Box
      gap="xs"
      padding="xs"
      radius="md"
      background="muted"
      width={COLUMN_WIDTH}
      grow
      shrink={false}
      dropAccepts={dropAccepts}
      onDrop={onDrop}
    >
      <Row justify="between">
        <Text weight="semibold">{title}</Text>
        <Badge>{cards.length}</Badge>
      </Row>
      {cards.length === 0 ? <Text muted>{emptyText ?? 'No tickets'}</Text> : null}
      {cards.slice(0, VISIBLE_CARDS).map((ticket) => (
        <Card
          key={ticket.id}
          {...card}
          card={ticket}
          draggable={moveOf(id, ticket.id) !== null}
        />
      ))}
      {cards.length > VISIBLE_CARDS ? (
        <Text muted>{`${cards.length - VISIBLE_CARDS} more`}</Text>
      ) : null}
    </Box>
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
      <Button variant="ghost" onPress={() => narrow({ hideDone: !current.hideDone })}>
        {current.hideDone ? 'Show done' : 'Hide done'}
      </Button>
    </Row>
  )
}

function Columns({ columns, unmapped, labels, organisation }: ColumnsProps) {
  const cards = [...COLUMNS.flatMap((column) => columns[column.id]), ...unmapped]
  const current = read(filters)
  const matches = createMatcher(current, new Set(columns.done))
  const shown = cards.filter(matches).length
  const other = unmapped.filter(matches)
  const movable = (['queued', 'spec'] as const).flatMap((id) =>
    columns[id].filter((card) => moveOf(id, card.id)).map((card) => card.id)
  )
  const failed = ticketFailure()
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
      {movable.length ? (
        <Text size="xs" muted>
          Drag a Queued or Spec card to In progress to launch or approve it.
        </Text>
      ) : null}
      {failed ? <Text tone="danger">{`${failed.ticketId}: ${failed.text}`}</Text> : null}
      <Box direction="row" scroll="x" align="stretch" gap="sm">
        {COLUMNS.map((column) => (
          <Column
            key={column.id}
            id={column.id}
            title={column.title}
            organisation={organisation}
            cards={columns[column.id].filter(matches)}
            emptyText={column.id === 'done' && current.hideDone ? 'Hidden' : undefined}
            review={column.id === 'review'}
            dropAccepts={column.id === 'in-progress' ? movable : undefined}
            onDrop={
              column.id === 'in-progress'
                ? (ticketId) => void dropCard(columns, ticketId)
                : undefined
            }
          />
        ))}
        {other.length ? (
          <Column title="Other phases" cards={other} organisation={organisation} showPhase />
        ) : null}
      </Box>
    </Stack>
  )
}

export default function Panel() {
  const current = read(board)
  if (openTicketId() !== null) {
    return <TicketPage />
  }
  return (
    <Stack gap="md">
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
