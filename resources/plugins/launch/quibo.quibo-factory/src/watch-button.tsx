import { atom, Button, plugin, read, Row, set, Text } from 'orca'

const failure = atom<{ id: string; error: string } | null>(null)

async function watch(id: string): Promise<void> {
  set(failure, null)
  let error: string | null
  try {
    ;({ error } = await plugin.request('engine-open-session', { ticketId: id }))
  } catch {
    error = 'Could not open the session'
  }
  if (error) {
    set(failure, { id, error })
  }
}

export function WatchButton({ id }: { id: string }) {
  const current = read(failure)
  return (
    <Row wrap gap="xs" justify="start">
      <Button variant="ghost" onPress={() => void watch(id)}>
        Watch
      </Button>
      {current?.id === id ? (
        <Text size="xs" muted>
          {current.error}
        </Text>
      ) : null}
    </Row>
  )
}
