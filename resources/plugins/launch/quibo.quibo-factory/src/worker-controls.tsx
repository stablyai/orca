import { atom, Button, Card, plugin, read, RelativeTime, Row, set, Stack, Text } from 'orca'
import type { ActionRequest, AuditEntry, Worker } from './workers-protocol'

type Reload = () => Promise<void>

const ACTIONS = {
  pause: { label: 'Pause', effect: 'Its current turn is interrupted. The session stays open.' },
  resume: { label: 'Resume', effect: 'It is told to continue where it left off.' },
  stop: { label: 'Stop', effect: 'Its pane and anything still running in it end.' }
} as const

const asking = atom<ActionRequest | null>(null)
const acting = atom<string | null>(null)
const actionError = atom<{ paneId: string; text: string } | null>(null)

async function workerAction(request: ActionRequest, reload: Reload): Promise<void> {
  const { paneId } = request.target
  set(asking, null)
  set(actionError, null)
  set(acting, paneId)
  try {
    const { error } = await plugin.request('workerAction', request)
    set(actionError, error === null ? null : { paneId, text: error })
  } catch {
    set(actionError, { paneId, text: 'The plugin worker did not answer' })
  }
  set(acting, null)
  await reload()
}

async function openChat(paneId: string, name: string): Promise<void> {
  set(actionError, null)
  try {
    const result = await plugin.request('openChat', { name })
    if (result.error) {
      set(actionError, { paneId, text: result.error })
    }
  } catch {
    set(actionError, { paneId, text: 'The plugin worker did not answer' })
  }
}

export function WorkerControls({
  worker,
  target,
  reload
}: {
  worker: Worker
  target: ActionRequest['target']
  reload: Reload
}) {
  const request = read(asking)
  const busy = read(acting) === worker.paneId
  const failed = read(actionError)
  const available = [
    ...(worker.status === 'running' ? (['pause'] as const) : []),
    ...(worker.status === 'idle' ? (['resume'] as const) : []),
    'stop' as const
  ]
  return (
    <Stack gap="xs">
      {request?.target.paneId === worker.paneId ? (
        <Card
          title={`${ACTIONS[request.action].label} ${request.target.name}?`}
          description={ACTIONS[request.action].effect}
        >
          <Row gap="xs">
            <Button
              tone={request.action === 'stop' ? 'danger' : 'neutral'}
              onPress={() => void workerAction(request, reload)}
            >{`Confirm ${request.action}`}</Button>
            <Button onPress={() => set(asking, null)}>Cancel</Button>
          </Row>
        </Card>
      ) : (
        <Row gap="xs">
          <Button onPress={() => void openChat(worker.paneId, target.name)}>Chat</Button>
          {available.map((action) => (
            <Button
              key={action}
              disabled={busy}
              onPress={() => set(asking, { action, target })}
            >
              {ACTIONS[action].label}
            </Button>
          ))}
        </Row>
      )}
      {failed?.paneId === worker.paneId ? (
        <Text size="sm" tone="danger">
          {failed.text}
        </Text>
      ) : null}
    </Stack>
  )
}

export function AuditLog({ entries }: { entries: AuditEntry[] }) {
  return entries.length === 0 ? null : (
    <Stack gap="xs">
      <Text weight="semibold">Recent actions</Text>
      {entries.map((entry) => (
        <Row key={`${entry.at}-${entry.paneId}`} justify="between">
          <Text size="sm" tone={entry.error === null ? 'neutral' : 'danger'} truncate>
            {`${ACTIONS[entry.action]?.label ?? entry.action} · ${entry.name}${entry.error === null ? '' : ` · ${entry.error}`}`}
          </Text>
          <RelativeTime at={entry.at} />
        </Row>
      ))}
    </Stack>
  )
}
