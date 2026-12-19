import {
  atom,
  Button,
  Input,
  plugin,
  read,
  Row,
  Select,
  set,
  Stack,
  Text,
  Textarea,
  update
} from 'orca'
import type { InboxMessage } from './inbox-protocol'

const NEW = 'new'
// Mirrors MESSAGE_MAX_LENGTH in worker/compose.mjs.
const MAX_LENGTH = 8000

// Keyed by thread so a draft never follows the user into another one.
const drafts = atom<Record<string, string>>({})
const replyTo = atom<Record<string, string>>({})
const errors = atom<Record<string, string>>({})
const sending = atom(false)
const composing = atom(false)
const recipient = atom('')
const ticket = atom('')

function edit(key: string, text: string): void {
  update(drafts, (all) => ({ ...all, [key]: text }))
}

async function deliver(
  key: string,
  request: () => Promise<{ error: string | null }>,
  onSent: () => Promise<void>
): Promise<void> {
  if (read(sending)) {
    return
  }
  set(sending, true)
  update(errors, (all) => ({ ...all, [key]: '' }))
  let error: string | null
  try {
    error = (await request()).error
  } catch {
    error = 'No answer. Refresh and check the thread before sending again.'
  }
  if (error) {
    const message = error
    update(errors, (all) => ({ ...all, [key]: message }))
  } else {
    edit(key, '')
    if (key === NEW) {
      set(recipient, '')
      set(ticket, '')
      set(composing, false)
    }
    await onSent()
  }
  set(sending, false)
}

export function AckButton({ id, onSent }: { id: number; onSent: () => Promise<void> }) {
  const key = `ack:${id}`
  const error = read(errors)[key]
  return (
    <Stack gap="xs">
      <Row>
        <Button
          onPress={() => void deliver(key, () => plugin.request('ack', { id }), onSent)}
          disabled={read(sending)}
        >
          Mark read
        </Button>
      </Row>
      {error ? <Text muted>{error}</Text> : null}
    </Stack>
  )
}

export function ReplyBar(props: {
  threadKey: string
  messages: InboxMessage[]
  onSent: () => Promise<void>
}) {
  const { threadKey, messages, onSent } = props
  // The server owns our identity, so the latest message can be our own: let the user pick.
  const latest = new Map(messages.map((message) => [message.sender, message]))
  const last = messages.at(-1)
  const target = latest.get(read(replyTo)[threadKey] ?? '') ?? last
  if (!target) {
    return null
  }
  const text = read(drafts)[threadKey] ?? ''
  const error = read(errors)[threadKey]
  const busy = read(sending)
  const send = (): void => {
    const value = read(drafts)[threadKey] ?? ''
    if (value.trim()) {
      void deliver(
        threadKey,
        () => plugin.request('reply', { id: target.id, text: value }),
        onSent
      )
    }
  }
  return (
    <Stack gap="xs">
      {latest.size > 1 ? (
        <Select
          label="Reply to"
          value={target.sender}
          options={[...latest.keys()].map((name) => ({ value: name, label: name }))}
          onChange={(name) => update(replyTo, (all) => ({ ...all, [threadKey]: name }))}
        />
      ) : null}
      <Textarea
        label={`Reply to ${target.sender}'s message`}
        value={text}
        maxLength={MAX_LENGTH}
        disabled={busy}
        onChange={(value) => edit(threadKey, value)}
        onSubmit={send}
      />
      {error ? <Text tone="danger">{error}</Text> : null}
      <Row justify="end">
        <Button variant="solid" disabled={busy || !text.trim()} onPress={send}>
          {busy ? 'Sending' : 'Send reply'}
        </Button>
      </Row>
    </Stack>
  )
}

export function Compose({ onSent }: { onSent: () => Promise<void> }) {
  if (!read(composing)) {
    return (
      <Row justify="end">
        <Button onPress={() => set(composing, true)}>New message</Button>
      </Row>
    )
  }
  const to = read(recipient)
  const about = read(ticket)
  const text = read(drafts)[NEW] ?? ''
  const error = read(errors)[NEW]
  const busy = read(sending)
  const send = (): void => {
    const value = read(drafts)[NEW] ?? ''
    const target = read(recipient)
    if (value.trim() && target.trim()) {
      void deliver(
        NEW,
        () => plugin.request('send', { to: target, ticket: read(ticket), text: value }),
        onSent
      )
    }
  }
  return (
    <Stack gap="xs">
      <Input label="To" value={to} disabled={busy} onChange={(value) => set(recipient, value)} />
      <Input
        label="Ticket (optional)"
        value={about}
        disabled={busy}
        onChange={(value) => set(ticket, value)}
      />
      <Textarea
        label="Message"
        value={text}
        maxLength={MAX_LENGTH}
        disabled={busy}
        onChange={(value) => edit(NEW, value)}
        onSubmit={send}
      />
      {error ? <Text tone="danger">{error}</Text> : null}
      <Row justify="end" gap="xs">
        <Button disabled={busy} onPress={() => set(composing, false)}>
          Close
        </Button>
        <Button variant="solid" disabled={busy || !to.trim() || !text.trim()} onPress={send}>
          {busy ? 'Sending' : 'Send'}
        </Button>
      </Row>
    </Stack>
  )
}
