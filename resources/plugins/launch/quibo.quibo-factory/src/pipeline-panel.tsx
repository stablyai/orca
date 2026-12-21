import { atom, Badge, Box, Button, Heading, Input, Link, plugin, read, Row, set, Stack, Text } from 'orca'
import { watchOrganisation } from './org-switch'
import { COLUMNS, type ColumnId } from './columns'
import type { Board, TicketCard } from './protocol'
import { startLiveReload } from './live-reload'
import { SampleNotice } from './sample-notice'
import { openTicket, openTicketId, TicketPage } from './ticket-detail'
import { OutageBanner, watchOutage } from './outage-banner'
import {
  filterPipeline,
  isDone,
  NO_PIPELINE_FILTER,
  PIPELINE_STATUSES,
  type PipelineFilter,
  type PipelineStatus
} from './pipeline-filter'

const POLL_MS = 10_000
const ID_WIDTH = 120
const PHASES_WIDTH = 150
const CELL_WIDTH = 96

const STATUS_LABELS: Record<PipelineStatus, string> = {
  all: 'All',
  running: 'Running',
  waiting: 'Waiting',
  done: 'Done'
}

type Tone = 'success' | 'danger' | 'warning'
type Cell = { label: string; tone?: Tone }
type Entry = { card: TicketCard; phase: number }

const board = atom<Board | null>(null)
const pipelineFilter = atom<PipelineFilter>(NO_PIPELINE_FILTER)

function narrow(change: Partial<PipelineFilter>): void {
  set(pipelineFilter, { ...read(pipelineFilter), ...change })
}

async function load(): Promise<void> {
  try {
    set(board, await plugin.request('tickets', null))
  } catch {
    set(board, { columns: null, unmapped: [], error: 'The plugin worker did not answer' })
  }
}

export function setup(): void {
  watchOrganisation(() => {
    set(board, null)
    return load()
  })
  watchOutage(load)
  void load()
  startLiveReload(load, () => plugin.request('tickets-revision', null), POLL_MS)
}

function rowsOf(columns: Record<ColumnId, TicketCard[]>): Entry[] {
  return COLUMNS.flatMap((column, phase) => columns[column.id].map((card) => ({ card, phase })))
}

const CI: Record<string, Cell> = {
  passing: { label: 'Passing', tone: 'success' },
  failing: { label: 'Failing', tone: 'danger' },
  pending: { label: 'Running', tone: 'warning' }
}
const REVIEW: Record<string, Cell> = {
  approved: { label: 'Approved', tone: 'success' },
  changes: { label: 'Changes', tone: 'danger' },
  pending: { label: 'Waiting', tone: 'warning' }
}

function Status({ cell }: { cell: Cell | undefined }) {
  return cell ? <Text size="sm" tone={cell.tone}>{`● ${cell.label}`}</Text> : <Text muted>-</Text>
}

function Phases({ phase }: Pick<Entry, 'phase'>) {
  return (
    <Row gap="xs">
      {COLUMNS.map((column, index) => (
        <Text
          key={column.id}
          size="sm"
          tone={index === phase ? 'success' : undefined}
          muted={index > phase}
        >
          {index <= phase ? '●' : '○'}
        </Text>
      ))}
      <Text size="xs" muted>
        {COLUMNS[phase].title}
      </Text>
    </Row>
  )
}

function Head() {
  const heads = ['PR', 'CI', 'Review', 'Merged']
  return (
    <Row gap="sm" align="center">
      <Box width={ID_WIDTH}>
        <Text size="xs" muted>
          Ticket
        </Text>
      </Box>
      <Box width={PHASES_WIDTH}>
        <Text size="xs" muted>
          Phase
        </Text>
      </Box>
      {heads.map((head) => (
        <Box key={head} width={CELL_WIDTH}>
          <Text size="xs" muted>
            {head}
          </Text>
        </Box>
      ))}
    </Row>
  )
}

function Line({ card, phase }: Entry) {
  const { pr } = card
  const merged = isDone({ card, phase })
  return (
    <Row gap="sm" align="center">
      <Box width={ID_WIDTH}>
        <Link onPress={() => void openTicket(card.id)}>{card.id}</Link>
      </Box>
      <Box width={PHASES_WIDTH}>
        <Phases phase={phase} />
      </Box>
      <Box width={CELL_WIDTH}>
        {pr ? (
          <Link href={pr.href ?? undefined}>{card.morePrs ? `${pr.label} +${card.morePrs}` : pr.label}</Link>
        ) : (
          <Text muted>-</Text>
        )}
      </Box>
      <Box width={CELL_WIDTH}>
        <Status cell={card.ci ? CI[card.ci] : undefined} />
      </Box>
      <Box width={CELL_WIDTH}>
        <Status cell={card.review ? REVIEW[card.review] : undefined} />
      </Box>
      <Box width={CELL_WIDTH}>
        {pr ? (
          <Status cell={merged ? { label: 'Merged', tone: 'success' } : { label: 'Open' }} />
        ) : (
          <Text muted>-</Text>
        )}
      </Box>
      {card.title ? (
        <Text size="sm" truncate>
          {card.title}
        </Text>
      ) : null}
    </Row>
  )
}

function FilterBar() {
  const current = read(pipelineFilter)
  return (
    <Row wrap gap="xs" align="center">
      {PIPELINE_STATUSES.map((status) => (
        <Button
          key={status}
          size="sm"
          variant={current.status === status ? 'solid' : 'ghost'}
          onPress={() => narrow({ status })}
        >
          {STATUS_LABELS[status]}
        </Button>
      ))}
      <Input
        label="Search pipeline"
        labelHidden
        type="search"
        placeholder="Search tickets"
        value={current.search}
        onChange={(search) => narrow({ search })}
      />
    </Row>
  )
}

export default function Panel() {
  const current = read(board)
  const entries = current?.columns ? rowsOf(current.columns) : []
  const filter = read(pipelineFilter)
  const rows = filterPipeline(entries, filter)
  const filtered = filter.status !== 'all' || filter.search.trim() !== ''
  if (openTicketId() !== null) {
    return <TicketPage />
  }
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Pipeline</Heading>
        <Row gap="xs">
          {entries.length ? <Badge>{filtered ? `${rows.length} of ${entries.length}` : entries.length}</Badge> : null}
          <Button onPress={() => void load()}>Refresh</Button>
        </Row>
      </Row>
      <OutageBanner />
      {current === null ? <Text muted>Loading tickets</Text> : null}
      {current?.error ? <Text muted>{current.error}</Text> : null}
      <SampleNotice sample={current?.sample} error={current?.error} reload={load} />
      {entries.length ? <FilterBar /> : null}
      {current?.columns && entries.length === 0 ? <Text muted>No tickets</Text> : null}
      {entries.length > 0 && rows.length === 0 ? (
        <Row gap="sm" align="center">
          <Text muted>No tickets match these filters</Text>
          <Button variant="ghost" onPress={() => set(pipelineFilter, NO_PIPELINE_FILTER)}>
            Clear filters
          </Button>
        </Row>
      ) : null}
      {rows.length ? (
        <Box scroll="x">
          <Stack gap="sm">
            <Head />
            {rows.map((row) => (
              <Line key={row.card.id} {...row} />
            ))}
          </Stack>
        </Box>
      ) : null}
    </Stack>
  )
}
