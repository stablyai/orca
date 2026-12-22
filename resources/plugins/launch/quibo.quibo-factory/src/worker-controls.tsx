import { atom, Button, Card, plugin, read, RelativeTime, Row, set, Stack, Text, Textarea } from 'orca'
import type { EngineActionResult, EngineActions } from './engine-actions-protocol'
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

const TICKET_POLL_MS = 2000

const engineActions = atom<EngineActions | null>(null)
const ticketActing = atom<string | null>(null)
/** The approval being rejected and the note typed so far. */
const rejecting = atom<{ approvalId: string; note: string } | null>(null)
const ticketError = atom<{ ticketId: string; text: string } | null>(null)

export async function loadTicketActions(ticketIds: string[]): Promise<void> {
  try {
    const next = await plugin.request('engine-actions', { ticketIds })
    const last = read(engineActions)
    // Several panels ask for their own tickets, so an answer must not drop the others'.
    const tickets = last?.organisation === next.organisation ? { ...last.tickets } : {}
    if (next.online) {
      for (const id of ticketIds) {
        delete tickets[id]
      }
    }
    set(engineActions, { ...next, tickets: { ...tickets, ...next.tickets } })
  } catch {
    const last = read(engineActions)
    if (last) {
      set(engineActions, { ...last, online: false, error: 'The plugin worker did not answer' })
    }
  }
}

/** Another org's ticket actions must not stay under the same card ids. */
export function forgetTicketActions(): void {
  set(engineActions, null)
  set(ticketError, null)
}

const watched: (() => (string | null)[])[] = []

/** Call from a panel's setup with the tickets whose actions are on screen. */
export function watchTicketActions(visible: () => (string | null)[]): void {
  if (watched.push(visible) > 1) {
    return
  }
  let busy = false
  setInterval(() => {
    const open = watched.flatMap((each) => each())
    const ticketIds = [...new Set(open.filter((id): id is string => Boolean(id)))]
    if (busy || ticketIds.length === 0) {
      return
    }
    busy = true
    void loadTicketActions(ticketIds).finally(() => (busy = false))
  }, TICKET_POLL_MS)
}

async function ticketAction(
  ticketId: string,
  send: () => Promise<EngineActionResult>
): Promise<void> {
  set(ticketError, null)
  set(ticketActing, ticketId)
  try {
    const { error } = await send()
    set(ticketError, error === null ? null : { ticketId, text: error })
  } catch {
    set(ticketError, { ticketId, text: 'The plugin worker did not answer' })
  }
  await loadTicketActions(Object.keys(read(engineActions)?.tickets ?? { [ticketId]: true }))
  set(ticketActing, null)
}

function launch(ticketId: string, organisation: string): Promise<void> {
  return ticketAction(ticketId, () =>
    plugin.request('engine-launch', { ticketId, organisation })
  )
}

function approve(
  ticketId: string,
  organisation: string,
  approvalId: string,
  approved: boolean,
  note = ''
): Promise<void> {
  return ticketAction(ticketId, () =>
    plugin.request('engine-approve', {
      ticketId,
      organisation,
      approvalId,
      approved,
      ...(note ? { note } : {})
    })
  )
}

/** The engine move a dragged card stands for: launch if queued, approve if in spec. */
export function ticketMove(
  ticketId: string,
  column: 'queued' | 'spec'
): (() => Promise<void>) | null {
  const state = read(engineActions)
  const actions = state?.tickets[ticketId]
  if (!state || !actions || state.online === false || read(ticketActing) !== null) {
    return null
  }
  const { organisation } = state
  if (column === 'queued') {
    return actions.launch ? () => launch(ticketId, organisation) : null
  }
  const { approvalId } = actions
  return approvalId ? () => approve(ticketId, organisation, approvalId, true) : null
}

export function ticketFailure(): { ticketId: string; text: string } | null {
  return read(ticketError)
}

/** Launch, approve and allow once. Renders nothing without an engine. */
export function TicketActions({
  ticketId,
  approveLabel = 'Approve'
}: {
  ticketId: string
  approveLabel?: string
}) {
  const state = read(engineActions)
  const actions = state?.tickets[ticketId]
  const failed = read(ticketError)
  const offline = state?.online === false
  const disabled = offline || read(ticketActing) !== null
  const offered =
    actions &&
    (actions.launch ||
      actions.conflict ||
      actions.approvalId ||
      actions.approvalBlocked ||
      actions.allowOnce.length)
  if (!actions || !offered) {
    return null
  }
  const { approvalId } = actions
  const target = { ticketId, organisation: state.organisation }
  const open = read(rejecting)
  const rejection = open && open.approvalId === approvalId ? open : null
  const decide = (approved: boolean, note?: string) => {
    if (approvalId) {
      set(rejecting, null)
      void approve(ticketId, state.organisation, approvalId, approved, note)
    }
  }
  const resolve = (status: 'done' | 'open') =>
    void ticketAction(ticketId, () =>
      plugin.request('engine-resolve-conflict', { ...target, status })
    )
  return (
    <Stack gap="xs">
      <Row wrap gap="xs">
        {actions.launch ? (
          <Button
            disabled={disabled}
            onPress={() => void launch(ticketId, state.organisation)}
          >
            Launch
          </Button>
        ) : null}
        {actions.conflict ? (
          <Button disabled={disabled} onPress={() => resolve('done')}>
            Keep result as done
          </Button>
        ) : null}
        {actions.conflict ? (
          <Button disabled={disabled} onPress={() => resolve('open')}>
            Run again
          </Button>
        ) : null}
        {approvalId ? (
          <Button disabled={disabled} onPress={() => decide(true)}>
            {approveLabel}
          </Button>
        ) : null}
        {approvalId && !rejection ? (
          <Button
            tone="danger"
            disabled={disabled}
            onPress={() => set(rejecting, { approvalId, note: '' })}
          >
            Reject
          </Button>
        ) : null}
        {actions.allowOnce.map((machine) => (
          <Button
            key={machine.id}
            disabled={disabled}
            onPress={() =>
              void ticketAction(ticketId, () =>
                plugin.request('engine-allow-machine', { ...target, machineId: machine.id })
              )
            }
          >{`Allow ${machine.name} once`}</Button>
        ))}
      </Row>
      {rejection ? (
        <Stack gap="xs">
          <Textarea
            label="What has to change? (optional)"
            value={rejection.note}
            disabled={disabled}
            onChange={(note) => set(rejecting, { ...rejection, note })}
          />
          <Row gap="xs">
            <Button
              tone="danger"
              disabled={disabled}
              onPress={() => decide(false, rejection.note.trim())}
            >
              Reject step
            </Button>
            <Button onPress={() => set(rejecting, null)}>Cancel</Button>
          </Row>
        </Stack>
      ) : null}
      {actions.approvalBlocked ? (
        <Text size="sm" tone="warning">
          Approve or reject this from another computer that has Run agents off. This app signs in as
          a runner, which cannot approve.
        </Text>
      ) : null}
      {offline ? (
        <Text muted size="sm">
          {state.error ?? 'Offline: nothing can be changed or launched'}
        </Text>
      ) : null}
      {failed?.ticketId === ticketId ? (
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
