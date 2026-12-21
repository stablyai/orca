import {
  atom,
  Badge,
  Button,
  EmptyState,
  Heading,
  List,
  ListItem,
  Markdown,
  plugin,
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
import { openTicket } from './ticket-detail'
import type { FocusAgentResult } from './workers-protocol'

const openKey = atom('')
// Full bodies of clipped messages, loaded when asked for.
const bodies = atom<Record<number, { text: string | null; error: string | null; loading: boolean }>>({})
const focusError = atom<string | null>(null)

const STATUS = {
  queued: { label: 'Queued', tone: 'warning' },
  notified: { label: 'Notified', tone: 'accent' },
  acked: { label: 'Acked', tone: 'success' },
  replied: { label: 'Replied', tone: 'success' }
} as const

export function openThread(key: string): void {
  set(focusError, null)
  set(openKey, key)
}

async function focusAgent(name: string): Promise<void> {
  set(focusError, null)
  try {
    const result: FocusAgentResult = await plugin.request('focusAgent', { name })
    set(focusError, result.error)
  } catch {
    set(focusError, 'The plugin worker did not answer')
  }
}

async function loadBody(id: number): Promise<void> {
  set(bodies, { ...read(bodies), [id]: { text: null, error: null, loading: true } })
  let result: { text: string | null; error: string | null }
  try {
    result = await plugin.request('message', { id })
  } catch {
    result = { text: null, error: 'The plugin worker did not answer' }
  }
  set(bodies, { ...read(bodies), [id]: { ...result, loading: false } })
}

function MessageBody({ message }: { message: InboxMessage }) {
  const full = read(bodies)[message.id]
  if (full?.text) {
    return <Markdown content={full.text} />
  }
  return (
    <Stack gap="xs">
      <Markdown content={message.text} />
      {message.clipped ? (
        <Row justify="start" gap="xs">
          <Button variant="ghost" disabled={full?.loading} onPress={() => void loadBody(message.id)}>
            {full?.loading ? 'Loading message' : 'Show full message'}
          </Button>
          {full?.error ? <Text size="xs" muted>{full.error}</Text> : null}
        </Row>
      ) : null}
    </Stack>
  )
}

function Message({ message, onSent }: { message: InboxMessage; onSent: () => Promise<void> }) {
  return (
    <Stack gap="xs">
      <Row justify="between">
        <Row gap="xs">
          <Button variant="ghost" onPress={() => void focusAgent(message.sender)}>{message.sender}</Button>
          <Text muted>→</Text>
          <Button variant="ghost" onPress={() => void focusAgent(message.recipient)}>{message.recipient}</Button>
        </Row>
        <RelativeTime at={message.at} muted />
      </Row>
      <Row gap="xs">
        <Badge>{`Role: ${senderRole(message.sender)}`}</Badge>
        <Badge tone={STATUS[message.status].tone}>{STATUS[message.status].label}</Badge>
        {message.urgent ? <Badge tone="warning">Urgent</Badge> : null}
        {message.ticket ? (
          <Button variant="ghost" onPress={() => void openTicket(message.ticket)}>{message.ticket}</Button>
        ) : null}
      </Row>
      <MessageBody message={message} />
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
          <Button onPress={() => openThread('')}>All threads</Button>
        </Row>
        {read(focusError) ? <Text muted>{read(focusError)}</Text> : null}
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
          onPress={() => openThread(thread.key)}
        />
      ))}
    </List>
  )
}
