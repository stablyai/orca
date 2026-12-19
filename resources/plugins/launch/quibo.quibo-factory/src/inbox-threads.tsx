import {
  atom,
  Badge,
  Button,
  EmptyState,
  Heading,
  List,
  ListItem,
  Markdown,
  read,
  RelativeTime,
  Row,
  Separator,
  set,
  Stack,
  Text
} from 'orca'
import { AckButton, ReplyBar } from './inbox-compose'
import type { InboxMessage } from './inbox-protocol'
import { senderRole, type Thread } from './thread-grouping'

const openKey = atom('')

export function openThread(key: string): void {
  set(openKey, key)
}

function Message({ message, onSent }: { message: InboxMessage; onSent: () => Promise<void> }) {
  return (
    <Stack gap="xs">
      <Row justify="between">
        <Text weight="medium">{`${message.sender} → ${message.recipient}`}</Text>
        <RelativeTime at={message.at} muted />
      </Row>
      <Row gap="xs">
        <Badge>{`Role: ${senderRole(message.sender)}`}</Badge>
        {message.unread ? (
          <Badge tone="accent">Not acked</Badge>
        ) : (
          <Badge tone="success">Acked</Badge>
        )}
        {message.urgent ? <Badge tone="warning">Urgent</Badge> : null}
      </Row>
      <Markdown content={message.text} />
      {message.unread && message.mine ? <AckButton id={message.id} onSent={onSent} /> : null}
      <Separator />
    </Stack>
  )
}

function summary({ messages }: Thread): string {
  const unread = messages.filter((message) => message.unread).length
  const last = messages.at(-1)
  return [
    `${messages.length} ${messages.length === 1 ? 'message' : 'messages'}`,
    unread > 0 ? `${unread} not acked` : 'all acked',
    ...(last ? [`last from ${last.sender}`] : [])
  ].join(' · ')
}

/** `shown` is the filtered list; an open thread is looked up in `all`. */
export function Threads(props: {
  all: Thread[]
  shown: Thread[]
  onSent: () => Promise<void>
}) {
  const { all, shown, onSent } = props
  const key = read(openKey)
  const open = all.find((thread) => thread.key === key)
  if (open) {
    return (
      <Stack gap="md">
        <Row justify="between">
          <Heading>{open.title}</Heading>
          <Button onPress={() => set(openKey, '')}>All threads</Button>
        </Row>
        {open.messages.map((message) => (
          <Message key={message.id} message={message} onSent={onSent} />
        ))}
        <ReplyBar threadKey={open.key} messages={open.messages} onSent={onSent} />
      </Stack>
    )
  }
  if (shown.length === 0) {
    return <EmptyState title="No messages" icon="bell" />
  }
  return (
    <List label="Threads">
      {shown.map((thread) => (
        <ListItem
          key={thread.key}
          title={thread.title}
          description={summary(thread)}
          onPress={() => set(openKey, thread.key)}
        />
      ))}
    </List>
  )
}
