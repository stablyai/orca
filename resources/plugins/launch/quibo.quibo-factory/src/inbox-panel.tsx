import {
  atom,
  Badge,
  Button,
  EmptyState,
  Heading,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  Stack,
  Switch,
  Text
} from 'orca'
import type { Inbox, InboxMessage } from './inbox-protocol'

const ALL = 'all'

const inbox = atom<Inbox | null>(null)
const recipient = atom(ALL)
const unreadOnly = atom(false)

async function load(): Promise<void> {
  try {
    set(inbox, await plugin.request('messages', null))
  } catch {
    set(inbox, { messages: [], error: 'The plugin worker did not answer' })
  }
}

export function setup(): void {
  void load()
}

function Message({ message }: { message: InboxMessage }) {
  return (
    <Stack gap="xs">
      <Row justify="between">
        <Text weight="medium">{`${message.sender} → ${message.recipient}`}</Text>
        <RelativeTime at={message.at} muted />
      </Row>
      {message.ticket || message.urgent || message.unread ? (
        <Row gap="xs">
          {message.ticket ? <Badge>{message.ticket}</Badge> : null}
          {message.urgent ? <Badge tone="warning">Urgent</Badge> : null}
          {message.unread ? <Badge tone="accent">Unread</Badge> : null}
        </Row>
      ) : null}
      <Text>{message.text}</Text>
      <Separator />
    </Stack>
  )
}

export default function InboxPanel() {
  const current = read(inbox)
  const selected = read(recipient)
  const onlyUnread = read(unreadOnly)
  const all = current?.messages ?? []
  const names = [...new Set(all.map((message) => message.recipient))].filter(Boolean).sort()
  // A refresh may no longer contain the chosen recipient.
  const active = names.includes(selected) ? selected : ALL
  const shown = all.filter(
    (message) =>
      (active === ALL || message.recipient === active) && (!onlyUnread || message.unread)
  )
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Inbox</Heading>
        <Button onPress={() => void load()}>Refresh</Button>
      </Row>
      {current === null ? <Text muted>Loading messages</Text> : null}
      {current?.error ? <Text muted>{current.error}</Text> : null}
      {all.length > 0 ? (
        <Row justify="between">
          <Select
            label="Recipient"
            labelHidden
            value={active}
            options={[
              { value: ALL, label: 'All recipients' },
              ...names.map((name) => ({ value: name, label: name }))
            ]}
            onChange={(value) => set(recipient, value)}
          />
          <Switch label="Unread only" checked={onlyUnread} onChange={(on) => set(unreadOnly, on)} />
        </Row>
      ) : null}
      {current && !current.error && shown.length === 0 ? (
        <EmptyState title="No messages" icon="bell" />
      ) : null}
      {shown.map((message) => (
        <Message key={message.id} message={message} />
      ))}
    </Stack>
  )
}
