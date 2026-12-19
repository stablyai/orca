import { atom, Button, Card, plugin, read, Row, set, Stack, Text } from 'orca'

const POLL_MS = 2000

type Item = {
  id: string
  state: 'queued' | 'sending' | 'uncertain' | 'failed'
  error: string | null
  to: string
  text: string
}
type Snapshot = { reconnecting: boolean; entries: Item[] }

const outbox = atom<Snapshot>({ reconnecting: false, entries: [] })
let reload: (() => Promise<void>) | undefined

async function check(): Promise<void> {
  try {
    const next = await plugin.request('outbox', null)
    const ids = new Set(next.entries.map((entry) => entry.id))
    const flushed = read(outbox).entries.some((entry) => !ids.has(entry.id))
    set(outbox, next)
    if (flushed) {
      await reload?.()
    }
  } catch {
    // The panel's own requests report a silent worker.
  }
}

/** Call from `setup`; `onFlush` runs when a waiting message leaves the queue. */
export function watchOutbox(onFlush: () => Promise<void>): void {
  reload = onFlush
  void check()
  setInterval(() => void check(), POLL_MS)
}

async function resolve(id: string, action: 'retry' | 'discard'): Promise<void> {
  await plugin.request('outbox-resolve', { id, action })
  await check()
}

function Held({ entry }: { entry: Item }) {
  return (
    <Card>
      <Stack gap="xs">
        <Text tone={entry.state === 'failed' ? 'danger' : 'warning'}>
          {entry.state === 'failed'
            ? `Not sent to ${entry.to}: ${entry.error}`
            : `No answer for the message to ${entry.to}. It may have arrived; check before sending again.`}
        </Text>
        <Text muted>{entry.text}</Text>
        <Row justify="end" gap="xs">
          <Button onPress={() => void resolve(entry.id, 'discard')}>Discard</Button>
          <Button onPress={() => void resolve(entry.id, 'retry')}>Send again</Button>
        </Row>
      </Stack>
    </Card>
  )
}

export function Outbox() {
  const { reconnecting, entries } = read(outbox)
  const waiting = entries.filter((entry) => entry.state === 'queued' || entry.state === 'sending')
  const held = entries.filter((entry) => entry.state === 'uncertain' || entry.state === 'failed')
  if (entries.length === 0) {
    return null
  }
  return (
    <Stack gap="xs">
      {waiting.length > 0 ? (
        <Card>
          <Stack gap="xs">
            <Text tone="warning">
              {`● ${reconnecting ? 'Reconnecting...' : 'Sending...'} ${waiting.length} queued.`}
            </Text>
            {waiting.map((entry) => (
              <Row key={entry.id} justify="end" gap="xs">
                <Text muted>{`To ${entry.to}: ${entry.text.slice(0, 80)}`}</Text>
                {entry.state === 'queued' ? (
                  <Button onPress={() => void resolve(entry.id, 'discard')}>Discard</Button>
                ) : null}
              </Row>
            ))}
          </Stack>
        </Card>
      ) : null}
      {held.map((entry) => (
        <Held key={entry.id} entry={entry} />
      ))}
    </Stack>
  )
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    outbox: { input: null; output: Snapshot }
    'outbox-resolve': {
      input: { id: string; action: 'retry' | 'discard' }
      output: { error: string | null }
    }
  }
}
