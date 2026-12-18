import {
  atom,
  Badge,
  Box,
  Button,
  Grid,
  Heading,
  Link,
  plugin,
  read,
  Row,
  set,
  Stack,
  Text
} from 'orca'
import { COLUMNS } from './columns'
import type { Board, TicketCard } from './protocol'

// Keeps the rendered tree small; a column says how many it left out.
const VISIBLE_CARDS = 25

const board = atom<Board | null>(null)

async function load(): Promise<void> {
  try {
    set(board, await plugin.request('tickets', null))
  } catch {
    set(board, { columns: null, unmapped: [], error: 'The plugin worker did not answer' })
  }
}

export function setup(): void {
  void load()
}

function Card({ card, showPhase }: { card: TicketCard; showPhase?: boolean }) {
  const { pr } = card
  return (
    <Box border radius="md" padding="sm" gap="xs" background="card">
      <Row justify="between" wrap gap="xs">
        <Text size="sm" weight="semibold">
          {card.id}
        </Text>
        {card.workflow ? <Badge>{card.workflow}</Badge> : null}
      </Row>
      {card.title ? <Text size="sm">{card.title}</Text> : null}
      {showPhase && card.phase ? <Text size="xs" muted>{`Phase: ${card.phase}`}</Text> : null}
      {card.worker || pr || card.usage ? (
        <Row wrap gap="sm">
          {card.worker ? (
            <Text size="xs" muted>
              {card.worker}
            </Text>
          ) : null}
          {pr?.href ? <Link href={pr.href}>{pr.label}</Link> : null}
          {pr && !pr.href ? (
            <Text size="xs" muted>
              {pr.label}
            </Text>
          ) : null}
          {card.morePrs > 0 ? <Text size="xs" muted>{`+${card.morePrs}`}</Text> : null}
          {card.usage ? <Badge>{card.usage}</Badge> : null}
        </Row>
      ) : null}
    </Box>
  )
}

type ColumnProps = { title: string; cards: TicketCard[]; showPhase?: boolean }

function Column({ title, cards, showPhase }: ColumnProps) {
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
            <Card key={card.id} card={card} showPhase={showPhase} />
          ))}
        </Grid>
      ) : null}
      {cards.length > VISIBLE_CARDS ? (
        <Text muted>{`${cards.length - VISIBLE_CARDS} more`}</Text>
      ) : null}
    </Stack>
  )
}

export default function Panel() {
  const current = read(board)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Kanban</Heading>
        <Button onPress={() => void load()}>Refresh</Button>
      </Row>
      {current === null ? <Text muted>Loading tickets</Text> : null}
      {current?.error ? <Text muted>{current.error}</Text> : null}
      {current?.columns
        ? COLUMNS.map((column) => (
            <Column key={column.id} title={column.title} cards={current.columns![column.id]} />
          ))
        : null}
      {current?.unmapped.length ? <Column title="Other phases" cards={current.unmapped} showPhase /> : null}
    </Stack>
  )
}
