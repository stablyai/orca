import { Badge, Button, EmptyState, Heading, Row, Separator, Stack, Text } from 'orca'
import type { NeedsOmar, NeedsOmarItem } from './needs-omar-protocol'
import { openTicket } from './ticket-detail'
import { TicketActions } from './worker-controls'

const REASONS = {
  escalation: { label: 'Escalation', tone: 'warning' },
  approval: { label: 'Approval needed', tone: 'accent' },
  merge: { label: 'Merge waiting', tone: 'accent' },
  spec: { label: 'Spec approval', tone: 'accent' },
  blocked: { label: 'Blocked', tone: 'neutral' },
  goal: { label: 'Goal off track', tone: 'warning' }
} as const

export function NeedsOmarQueue(props: {
  queue: NeedsOmar
  threadKeys: Set<string>
  onOpen: (key: string) => void
}) {
  const { queue, threadKeys, onOpen } = props
  const threadOf = (item: NeedsOmarItem) => `ticket:${item.ticket}`
  return (
    <Stack gap="sm">
      <Heading>{`Needs you (${queue.total})`}</Heading>
      {queue.total === 0 && queue.warnings.length === 0 ? (
        <EmptyState
          title="Nothing needs you"
          description="Spec approvals, merges waiting for you and off-track goals show up here."
          icon="check"
        />
      ) : null}
      {queue.items.map((item) => (
        <Stack key={item.key} gap="xs">
          <Row justify="between" wrap gap="xs">
            <Row gap="xs">
              <Badge tone={REASONS[item.reason].tone}>{REASONS[item.reason].label}</Badge>
              <Text weight="medium">{item.title}</Text>
            </Row>
            {threadKeys.has(threadOf(item)) ? (
              <Button onPress={() => onOpen(threadOf(item))}>Open thread</Button>
            ) : null}
          </Row>
          <Text muted>{item.detail}</Text>
          {item.key.startsWith('ticket:') ? (
            <Row justify="start" wrap gap="xs">
              <Button variant="ghost" onPress={() => void openTicket(item.ticket)}>
                {`Open ${item.ticket}`}
              </Button>
              <TicketActions ticketId={item.ticket} />
            </Row>
          ) : null}
        </Stack>
      ))}
      {queue.total > queue.items.length ? (
        <Text muted>{`Showing the first ${queue.items.length}.`}</Text>
      ) : null}
      {queue.warnings.map((warning) => (
        <Text key={warning} muted>
          {warning}
        </Text>
      ))}
      <Separator />
    </Stack>
  )
}
