// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { StructuredSessionBackgroundTasksView } from '../../../../../../shared/agent-session/view/structured-session-background-tasks-view'
import type { WorkerDockSnapshot } from '../../../../../../shared/orchestration/dock/worker-dock'
import type { WorkerDockRowView } from './dock/WorkerDockRow'
import { NativeChatWorkerDockFrame } from './dock/NativeChatWorkerDockFrame'
import { WorkerDockRowAction } from './dock/WorkerDockRowAction'
import { NativeChatStructuredSessionStatus } from './NativeChatStructuredSessionStatus'

const hoisted = vi.hoisted(() => {
  const state: {
    rpc: ReturnType<
      typeof vi.fn<(target: unknown, method: string, params: unknown) => Promise<unknown>>
    >
    party: string
    available: boolean
    rows: WorkerDockRowView[]
    // The feed's identities can move ahead of its row detail (a metadata-only update).
    identities: WorkerDockSnapshot['identities'] | null
    // The feed's live loss count, which moves at publication, before React renders.
    losses: number
    // The feed's reader for it; a replaced feed brings a new one.
    readLosses: () => number
    approvals: readonly {
      approval: {
        state: 'open'
        worker: { dispatchId: string }
        summary: { title: string }
      }
      at: string
    }[]
  } = {
    rpc: vi.fn<(target: unknown, method: string, params: unknown) => Promise<unknown>>(),
    party: 'party-synthetic',
    available: true,
    rows: [],
    identities: null,
    losses: 0,
    readLosses: () => 0,
    approvals: []
  }
  return state
})
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: hoisted.rpc }))
vi.mock('../../worker-approvals/native-chat-worker-approval-feed', () => ({
  useNativeChatPinnedWorkerApprovals: () => hoisted.approvals
}))
vi.mock('./dock/worker-dock-feed', () => ({
  useWorkerDockFeed: () => ({
    party: hoisted.party,
    available: hoisted.available,
    rows: new Map(hoisted.rows.map((row) => [row.id, row])),
    snapshot: {
      identities:
        hoisted.identities ??
        hoisted.rows.map(
          ({ id, dispatchId, state, changedAt, settlement, ownerActionsAvailable }) => ({
            id,
            dispatchId,
            state,
            changedAt,
            settlement,
            ownerActionsAvailable,
            hasModel: false
          })
        )
    },
    loadWindow: async () => {},
    readLosses: hoisted.readLosses
  })
}))

const worker: WorkerDockRowView = {
  id: 'home/source/worker/slot-1',
  dispatchId: 'attempt-1',
  source: 'source',
  kind: 'worker',
  name: 'Verifier',
  title: 'Review journal',
  model: null,
  state: 'running',
  changedAt: null,
  startedAt: null,
  reason: null,
  settlement: null,
  resultId: null,
  stoppable: true,
  ownerActionsAvailable: true
}
const STOP = 'Stop Verifier · Review journal'

const tasks: StructuredSessionBackgroundTasksView = {
  show: true,
  isMonitoring: true,
  tasks: [],
  settledTasks: [],
  supportsStop: true,
  offersStopAll: false,
  incomplete: false
}

function tree() {
  return (
    <TooltipProvider>
      <NativeChatWorkerDockFrame>
        <NativeChatStructuredSessionStatus
          sessionId="session-synthetic"
          target={{ kind: 'local' }}
          paneKey="pane-synthetic"
          isVisible
          backgroundTasks={tasks}
          stop={{ stoppingTaskIds: new Set(), stoppingAll: false, onStop: vi.fn() }}
        />
      </NativeChatWorkerDockFrame>
    </TooltipProvider>
  )
}

function renderDock(options?: { strict?: boolean }) {
  const view = render(tree(), options?.strict ? { wrapper: StrictMode } : undefined)
  fireEvent.click(screen.getByRole('button', { expanded: false }))
  return { update: () => view.rerender(tree()) }
}

const stopCalls = () =>
  hoisted.rpc.mock.calls.filter(([, method]) => method === 'orchestration.workerDockStop')

function identity(patch: Partial<WorkerDockSnapshot['identities'][number]>) {
  return {
    id: worker.id,
    dispatchId: worker.dispatchId,
    state: worker.state,
    changedAt: null,
    settlement: null,
    ownerActionsAvailable: true,
    hasModel: false,
    ...patch
  }
}

/** Press Stop, let it fail once, and return to the failure's Retry. */
async function failFirstStop(options?: { strict?: boolean }) {
  hoisted.rpc.mockImplementation(async (_target, method) => {
    if (method === 'orchestration.workerDockStop' && stopCalls().length === 1) {
      throw new Error('Connection dropped')
    }
    return {}
  })
  const dock = renderDock(options)
  fireEvent.click(screen.getByRole('button', { name: STOP }))
  await screen.findByText('Connection dropped')
  return dock
}

async function pressRetry() {
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await act(async () => {})
}

beforeEach(() => {
  hoisted.rpc.mockReset()
  hoisted.rpc.mockResolvedValue({})
  hoisted.party = 'party-synthetic'
  hoisted.available = true
  hoisted.rows = [worker]
  hoisted.identities = null
  hoisted.losses = 0
  hoisted.readLosses = () => hoisted.losses
  hoisted.approvals = []
})
afterEach(cleanup)

it('retries a failed Stop with the same request id while the worker can still stop', async () => {
  await failFirstStop()
  await pressRetry()
  const calls = stopCalls()
  expect(calls).toHaveLength(2)
  expect(calls[1][2]).toEqual(calls[0][2])
})

// A ready worker whose activity the host can't verify, and a launch whose outcome was never
// seen, both read as unavailable with an explicit stoppable detail on a live feed.
it.each([
  ['ready with unverified activity', { changedAt: 1_795_000_000_000 }],
  ['start unknown', { changedAt: null }]
])('stops a %s worker on a live feed, first press and Retry', async (_name, patch) => {
  hoisted.rows = [{ ...worker, ...patch, state: 'unavailable' }]
  await failFirstStop()
  await pressRetry()
  expect(stopCalls()).toHaveLength(2)
  expect(screen.queryByText("Can't stop now")).toBeNull()
})

it('sends no Stop for an unavailable worker once the feed itself is offline', async () => {
  hoisted.rows = [{ ...worker, state: 'unavailable' }]
  const dock = await failFirstStop()
  hoisted.available = false
  hoisted.losses++
  dock.update()
  await pressRetry()
  expect(await screen.findByText("Can't stop now")).toBeInTheDocument()
  expect(stopCalls()).toHaveLength(1)
  // The offline row offers no Stop to press either.
  expect(screen.queryByRole('button', { name: /^Stop Verifier/ })).toBeNull()
})

it('sends no Retry Stop once a metadata-only update settled the worker', async () => {
  const dock = await failFirstStop()
  // The identity settles; the row detail still reads as a stoppable running worker.
  hoisted.identities = [identity({ state: 'unexpected', settlement: 'settled:attempt-1' })]
  dock.update()
  await pressRetry()
  expect(await screen.findByText('Already stopped')).toBeInTheDocument()
  expect(screen.queryByText('Worker status unavailable')).toBeNull()
  // A settled worker can't be stopped again, so the line offers no Retry.
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  expect(stopCalls()).toHaveLength(1)
})

it('reads Already stopped when the settled worker has no cached detail, and keeps focus', async () => {
  const dock = await failFirstStop()
  hoisted.rows = []
  hoisted.identities = [identity({ state: 'failed', settlement: 'settled:attempt-1' })]
  dock.update()
  const retry = screen.getByRole('button', { name: 'Retry' })
  retry.focus()
  fireEvent.click(retry)
  expect(await screen.findByText('Already stopped')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Dismiss' })).toHaveFocus()
  expect(stopCalls()).toHaveLength(1)
})

it('sends no Retry Stop once the current identity is stopping, even with stale stoppable detail', async () => {
  const dock = await failFirstStop()
  hoisted.identities = [identity({ state: 'stopping' })]
  dock.update()
  await pressRetry()
  expect(await screen.findByText("Can't stop now")).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  expect(stopCalls()).toHaveLength(1)
})

it('sends no Retry Stop for the old dispatch once another worker holds its row', async () => {
  const dock = await failFirstStop()
  hoisted.identities = [identity({ dispatchId: 'attempt-2' })]
  dock.update()
  await pressRetry()
  await screen.findByText("Can't stop now")
  expect(stopCalls()).toHaveLength(1)
})

it('sends no Retry Stop after reconnecting to another party', async () => {
  const dock = await failFirstStop()
  hoisted.party = 'party-reconnected'
  dock.update()
  await pressRetry()
  await screen.findByText("Can't stop now")
  expect(stopCalls()).toHaveLength(1)
})

function outageAndRecovery(dock: { update: () => void }) {
  hoisted.available = false
  hoisted.losses++
  dock.update()
  hoisted.available = true
  dock.update()
}

it('sends Stop for a held mouse press with no outage', () => {
  renderDock()
  const stop = screen.getByRole('button', { name: STOP })
  fireEvent.pointerDown(stop, { button: 0, pointerId: 1 })
  fireEvent.pointerUp(stop, { button: 0, pointerId: 1 })
  fireEvent.click(stop, { detail: 1 })
  expect(stopCalls()).toHaveLength(1)
})

it('cancels a held mouse press on Stop when the feed drops, even if it recovers before release', async () => {
  const dock = renderDock()
  const stop = screen.getByRole('button', { name: STOP })
  fireEvent.pointerDown(stop, { button: 0, pointerId: 1 })
  outageAndRecovery(dock)
  fireEvent.pointerUp(stop, { button: 0, pointerId: 1 })
  fireEvent.click(stop, { detail: 1 })
  await act(async () => {})
  expect(stopCalls()).toHaveLength(0)
  // After release, a fresh press stops it.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
  const fresh = screen.getByRole('button', { name: STOP })
  fireEvent.pointerDown(fresh, { button: 0, pointerId: 2 })
  fireEvent.pointerUp(fresh, { button: 0, pointerId: 2 })
  fireEvent.click(fresh, { detail: 1 })
  expect(stopCalls()).toHaveLength(1)
})

it('cancels a held Space press on Stop when the feed drops, even if it recovers before release', async () => {
  const dock = renderDock()
  const stop = screen.getByRole('button', { name: STOP })
  fireEvent.keyDown(stop, { key: ' ' })
  outageAndRecovery(dock)
  fireEvent.keyUp(stop, { key: ' ' })
  fireEvent.click(stop)
  await act(async () => {})
  expect(stopCalls()).toHaveLength(0)
})

it('keeps a held Space press cancelled across an unrelated pointer release', async () => {
  const dock = renderDock()
  const stop = screen.getByRole('button', { name: STOP })
  stop.focus()
  fireEvent.keyDown(stop, { key: ' ' })
  // A click elsewhere that keeps focus on Stop ends the dock's own hold before Space is released.
  fireEvent.pointerDown(document.body, { button: 0, pointerId: 3 })
  fireEvent.pointerUp(document.body, { button: 0, pointerId: 3 })
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
  outageAndRecovery(dock)
  fireEvent.keyUp(stop, { key: ' ' })
  fireEvent.click(stop)
  await act(async () => {})
  expect(stopCalls()).toHaveLength(0)
})

it('cancels a held Space press when a loss and recovery are published before React renders', async () => {
  renderDock()
  const stop = screen.getByRole('button', { name: STOP })
  fireEvent.keyDown(stop, { key: ' ' })
  // Both publications land before any render: only the feed's live loss count moved.
  hoisted.losses++
  fireEvent.keyUp(stop, { key: ' ' })
  fireEvent.click(stop)
  await act(async () => {})
  expect(stopCalls()).toHaveLength(0)
})

const approval = {
  approval: {
    state: 'open' as const,
    worker: { dispatchId: worker.dispatchId },
    summary: { title: 'Run the migration?' }
  },
  at: '2026-11-23T12:00:00.000Z'
}

it.each([
  ['no approval', []],
  ['an open approval', [approval]]
])(
  'shows no Stop and sends none while the current identity is stopping over stale detail, with %s',
  async (_name, approvals) => {
    hoisted.approvals = approvals
    // The detail still reads as a stoppable running worker; the identity has moved on.
    hoisted.identities = [identity({ state: 'stopping' })]
    renderDock()
    expect(screen.queryByRole('button', { name: STOP })).toBeNull()
    // The card row carries its state in the row's accessible name.
    expect(screen.queryByRole('button', { name: /· Waiting on you$/ })).toBeNull()
    expect(stopCalls()).toHaveLength(0)
  }
)

it('still stops a running worker that is waiting on an approval', async () => {
  hoisted.approvals = [approval]
  renderDock()
  expect(screen.getByRole('button', { name: /· Waiting on you$/ })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: STOP }), { detail: 1 })
  await act(async () => {})
  expect(stopCalls()).toHaveLength(1)
})

it('cancels a mouse hold across an outage even when a fresh Space press overlaps its release', async () => {
  const dock = renderDock()
  const stop = screen.getByRole('button', { name: STOP })
  fireEvent.pointerDown(stop, { button: 0, pointerId: 1 })
  outageAndRecovery(dock)
  // Space starts after the recovery, so it is a fresh press of its own.
  fireEvent.keyDown(stop, { key: ' ' })
  fireEvent.pointerUp(stop, { button: 0, pointerId: 1 })
  fireEvent.click(stop, { detail: 1 })
  await act(async () => {})
  expect(stopCalls()).toHaveLength(0)
  fireEvent.keyUp(stop, { key: ' ' })
  fireEvent.click(stop)
  await act(async () => {})
  expect(stopCalls()).toHaveLength(1)
})

it('sends no Stop when a cancelled mouse press is released while a fresh touch is held', async () => {
  const dock = renderDock()
  const stop = screen.getByRole('button', { name: STOP })
  fireEvent.pointerDown(stop, { button: 0, pointerId: 1, pointerType: 'mouse' })
  outageAndRecovery(dock)
  fireEvent.pointerDown(stop, { button: 0, pointerId: 2, pointerType: 'touch' })
  // The mouse's own release clicks: that click is the cancelled mouse press, not the touch.
  fireEvent.pointerUp(stop, { button: 0, pointerId: 1, pointerType: 'mouse' })
  fireEvent.click(stop, { detail: 1 })
  await act(async () => {})
  expect(stopCalls()).toHaveLength(0)
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
  // The touch started after the recovery, so its own release stops, even though a touch leaves
  // the button between its release and its click.
  fireEvent.pointerUp(stop, { button: 0, pointerId: 2, pointerType: 'touch' })
  fireEvent.pointerLeave(stop, { pointerId: 2, pointerType: 'touch' })
  fireEvent.click(stop, { detail: 1 })
  await act(async () => {})
  expect(stopCalls()).toHaveLength(1)
})

it('keeps a held Space press cancelled when a different key is released', async () => {
  const dock = renderDock()
  const stop = screen.getByRole('button', { name: STOP })
  fireEvent.keyDown(stop, { key: ' ' })
  outageAndRecovery(dock)
  fireEvent.keyUp(stop, { key: 'Enter' })
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
  fireEvent.keyUp(stop, { key: ' ' })
  fireEvent.click(stop)
  await act(async () => {})
  expect(stopCalls()).toHaveLength(0)
})

it('cancels a held Space press when the feed is replaced during it, then takes a fresh press', async () => {
  const dock = renderDock()
  const stop = screen.getByRole('button', { name: STOP })
  fireEvent.keyDown(stop, { key: ' ' })
  // A new feed for the same button starts its own count, which can match the old one.
  hoisted.readLosses = () => hoisted.losses
  dock.update()
  fireEvent.keyUp(stop, { key: ' ' })
  fireEvent.click(stop)
  await act(async () => {})
  expect(stopCalls()).toHaveLength(0)
  fireEvent.keyDown(stop, { key: ' ' })
  fireEvent.keyUp(stop, { key: ' ' })
  fireEvent.click(stop)
  await act(async () => {})
  expect(stopCalls()).toHaveLength(1)
})

/** Retry with focus on it, holding the retried Stop open until the test rejects it. */
async function retryHeldOpen(beforeRetry?: () => void, options?: { strict?: boolean }) {
  await failFirstStop(options)
  let reject: (error: Error) => void = () => {}
  let resolve: (value: unknown) => void = () => {}
  hoisted.rpc.mockImplementation((_target, method) =>
    method === 'orchestration.workerDockStop'
      ? new Promise((ok, fail) => {
          resolve = ok
          reject = fail
        })
      : Promise.resolve({})
  )
  const retry = screen.getByRole('button', { name: 'Retry' })
  beforeRetry?.()
  retry.focus()
  fireEvent.click(retry)
  await act(async () => {})
  const toggle = screen.getByRole('button', { expanded: true })
  // The line left with focus, so focus waits on the dock toggle.
  expect(toggle).toHaveFocus()
  return {
    toggle,
    resolveLate: async () => {
      await act(async () => resolve({}))
    },
    rejectLate: async () => {
      await act(async () => reject(new Error('Connection dropped')))
      await screen.findByText('Connection dropped')
    }
  }
}

it('hands focus to the next line when it stayed parked for the whole attempt', async () => {
  const { rejectLate } = await retryHeldOpen()
  await rejectLate()
  expect(screen.getByRole('button', { name: 'Retry' })).toHaveFocus()
})

it('leaves focus on the toggle when the user left it and came back during the attempt', async () => {
  const { toggle, rejectLate } = await retryHeldOpen()
  screen.getByRole('region', { name: 'Workers' }).focus()
  toggle.focus()
  await rejectLate()
  expect(toggle).toHaveFocus()
})

it('leaves focus where the user moved it during the attempt', async () => {
  const { rejectLate } = await retryHeldOpen()
  const roster = screen.getByRole('region', { name: 'Workers' })
  roster.focus()
  await rejectLate()
  expect(roster).toHaveFocus()
})

it.each([
  ['parked before the owner unmounts', true],
  ['parked by the line while it unmounts with its owner', false]
])('leaves no focus handoff listener once the owner unmounts, %s', async (_name, parkFirst) => {
  const added = new Set<EventListenerOrEventListenerObject>()
  const add = vi.spyOn(document, 'addEventListener').mockImplementation(function (
    this: Document,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions
  ) {
    if (type === 'focusin' && listener) {
      added.add(listener)
    }
    EventTarget.prototype.addEventListener.call(this, type, listener, options)
  })
  const remove = vi.spyOn(document, 'removeEventListener').mockImplementation(function (
    this: Document,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions
  ) {
    if (type === 'focusin' && listener) {
      added.delete(listener)
    }
    EventTarget.prototype.removeEventListener.call(this, type, listener, options)
  })
  try {
    if (parkFirst) {
      await retryHeldOpen()
    } else {
      await failFirstStop()
      screen.getByRole('button', { name: 'Retry' }).focus()
    }
    cleanup()
    await act(async () => {})
    expect(added.size).toBe(0)
  } finally {
    add.mockRestore()
    remove.mockRestore()
  }
})

const builder: WorkerDockRowView = {
  ...worker,
  id: 'home/source/worker/slot-2',
  dispatchId: 'attempt-2',
  name: 'Builder',
  title: 'Build docs'
}
const STOP_BUILDER = 'Stop Builder · Build docs'

/** The first worker's Stop fails once, then its Retry is held open with focus parked on the
 *  toggle, while the second worker's Stop is held open too. Each rejects when the test says. */
async function twoAttemptsHeldOpen() {
  hoisted.rows = [worker, builder]
  const held = new Map<string, (error: Error) => void>()
  hoisted.rpc.mockImplementation((_target, method, params) => {
    if (method !== 'orchestration.workerDockStop') {
      return Promise.resolve({})
    }
    if (stopCalls().length === 1) {
      return Promise.reject(new Error('Connection dropped'))
    }
    const dispatch =
      params && typeof params === 'object' && 'dispatch' in params ? String(params.dispatch) : ''
    return new Promise((_resolve, fail) => {
      held.set(dispatch, fail)
    })
  })
  renderDock()
  fireEvent.click(screen.getByRole('button', { name: STOP }))
  const retry = await screen.findByRole('button', { name: 'Retry' })
  retry.focus()
  fireEvent.click(retry)
  await act(async () => {})
  fireEvent.click(screen.getByRole('button', { name: STOP_BUILDER }))
  await act(async () => {})
  const toggle = screen.getByRole('button', { expanded: true })
  expect(toggle).toHaveFocus()
  return {
    toggle,
    fail: async (dispatch: string, message: string) => {
      await act(async () => held.get(dispatch)?.(new Error(message)))
      await screen.findByText(message)
    }
  }
}

it("keeps another dispatch's failure from taking focus parked for a pending Retry", async () => {
  const { toggle, fail } = await twoAttemptsHeldOpen()
  await fail(builder.dispatchId, 'Host busy')
  expect(toggle).toHaveFocus()
  // The parked Retry's own next line still takes it.
  await fail(worker.dispatchId, 'Connection dropped')
  expect(screen.getByRole('button', { name: 'Retry' })).toHaveFocus()
})

it('hands focus back to a pending Retry whose failure reuses the line another dispatch showed', async () => {
  const { toggle, fail } = await twoAttemptsHeldOpen()
  // The same text and Retry state keep the line mounted, now holding the parked attempt's failure.
  await fail(builder.dispatchId, 'Connection dropped')
  expect(toggle).toHaveFocus()
  await fail(worker.dispatchId, 'Connection dropped')
  expect(screen.getByRole('button', { name: 'Retry' })).toHaveFocus()
})

it("leaves focus on the toggle after a Dismiss, even when another dispatch's Retry fails later", async () => {
  const { toggle, fail } = await twoAttemptsHeldOpen()
  await fail(builder.dispatchId, 'Host busy')
  const dismiss = screen.getByRole('button', { name: 'Dismiss' })
  dismiss.focus()
  fireEvent.click(dismiss)
  await act(async () => {})
  expect(screen.queryByText('Host busy')).toBeNull()
  expect(toggle).toHaveFocus()
  await fail(worker.dispatchId, 'Connection dropped')
  expect(toggle).toHaveFocus()
})

type ListenerEntry = { type: string; listener: unknown; capture: boolean }
const sameListener = (a: ListenerEntry) => (b: ListenerEntry) =>
  a.type === b.type && a.listener === b.listener && a.capture === b.capture

/** Records registrations on a target through call-through spies, so the target keeps its own
 *  listener store. `live` replays the calls in order with the DOM's rules: one registration per
 *  type, callback and capture flag (adding it again is a no-op), and a removal drops it.
 *  `since` lists what is live now and was not in an earlier `live` snapshot, so listeners other
 *  components hold for their whole lifetime stay out of the count. */
function recordListeners(target: EventTarget, types: readonly string[]) {
  const add = vi.spyOn(target, 'addEventListener')
  const remove = vi.spyOn(target, 'removeEventListener')
  const entry = ([type, listener, options]: readonly unknown[]): ListenerEntry | null =>
    typeof type === 'string' && types.includes(type)
      ? {
          type,
          listener,
          capture:
            typeof options === 'boolean'
              ? options
              : Boolean(
                  options && typeof options === 'object' && 'capture' in options
                    ? options.capture
                    : false
                )
        }
      : null
  const live = (): ListenerEntry[] => {
    const calls = [
      ...add.mock.calls.map((args, i) => ({
        added: true,
        at: add.mock.invocationCallOrder[i],
        args
      })),
      ...remove.mock.calls.map((args, i) => ({
        added: false,
        at: remove.mock.invocationCallOrder[i],
        args
      }))
    ].sort((a, b) => a.at - b.at)
    const registered: ListenerEntry[] = []
    for (const call of calls) {
      const next = entry(call.args)
      const at = next ? registered.findIndex(sameListener(next)) : -1
      if (next && call.added && at === -1) {
        registered.push(next)
      } else if (next && !call.added && at !== -1) {
        registered.splice(at, 1)
      }
    }
    return registered
  }
  return {
    live,
    added: () => add.mock.calls.filter((args) => entry(args) !== null).length,
    since: (before: readonly ListenerEntry[]) =>
      live().filter((current) => !before.some(sameListener(current))),
    restore: () => {
      add.mockRestore()
      remove.mockRestore()
    }
  }
}

/** One row action under a host that outlives it, so its own unmount is tested apart from any
 *  dock or frame teardown. */
function ActionHost({ shown }: { shown: boolean }) {
  return (
    <TooltipProvider>
      <div data-testid="action-host">
        {shown ? <WorkerDockRowAction row={worker} pending={false} onAction={vi.fn()} /> : null}
      </div>
    </TooltipProvider>
  )
}

it('removes the window release listeners of a held press when only its row action unmounts', () => {
  const release = recordListeners(window, ['pointerup', 'pointercancel'])
  try {
    const view = render(<ActionHost shown />)
    const before = release.live()
    fireEvent.pointerDown(screen.getByRole('button', { name: STOP }), { button: 0, pointerId: 1 })
    const held = release.since(before)
    // Grouped by callback: the CI runner can deliver one press to the handler more than once,
    // and each delivery registers its own release callback.
    const callbacks = [...new Set(held.map((entry) => entry.listener))]
    expect(callbacks.length).toBeGreaterThan(0)
    for (const callback of callbacks) {
      // Each release callback serves both types, in the capture phase.
      expect(held.filter((entry) => entry.listener === callback)).toEqual([
        { type: 'pointerup', listener: callback, capture: true },
        { type: 'pointercancel', listener: callback, capture: true }
      ])
    }
    // The action unmounts mid-press; its host stays mounted.
    view.rerender(<ActionHost shown={false} />)
    expect(screen.queryByRole('button', { name: STOP })).toBeNull()
    expect(screen.getByTestId('action-host')).toBeInTheDocument()
    expect(release.since(before)).toEqual([])
  } finally {
    release.restore()
  }
})

it('arms a focus claim only for a pressed Retry, and a Dismiss leaves none', async () => {
  const focus = recordListeners(document, ['focusin'])
  try {
    let before: ListenerEntry[] = []
    const { toggle, rejectLate } = await retryHeldOpen(() => {
      before = focus.live()
    })
    // Control: the Retry's attempt holds focus for its next line.
    expect(focus.since(before)).toEqual([
      { type: 'focusin', listener: expect.any(Function), capture: true }
    ])
    await rejectLate()
    expect(focus.since(before)).toEqual([])
    const dismiss = screen.getByRole('button', { name: 'Dismiss' })
    dismiss.focus()
    // Count registrations directly so a claim briefly armed by Dismiss before parent cleanup
    // releases it would still fail.
    const addsBeforeDismiss = focus.added()
    fireEvent.click(dismiss)
    await act(async () => {})
    expect(screen.queryByText('Connection dropped')).toBeNull()
    expect(toggle).toHaveFocus()
    expect(focus.added()).toBe(addsBeforeDismiss)
    expect(focus.since(before)).toEqual([])
  } finally {
    focus.restore()
  }
})

it('leaves no focus claim when a focused final line leaves for another attempt', async () => {
  const focus = recordListeners(document, ['focusin'])
  try {
    hoisted.rows = [worker, builder]
    hoisted.rpc.mockImplementation(async (_target, method) => {
      if (method !== 'orchestration.workerDockStop') {
        return {}
      }
      throw new Error(stopCalls().length === 1 ? 'Connection dropped' : 'Host busy')
    })
    const dock = renderDock()
    const before = focus.live()
    fireEvent.click(screen.getByRole('button', { name: STOP }))
    await screen.findByText('Connection dropped')
    // The worker settles with its detail evicted, so its Retry ends as a final line.
    hoisted.rows = [builder]
    hoisted.identities = [
      identity({ state: 'failed', settlement: 'settled:attempt-1' }),
      identity({ id: builder.id, dispatchId: builder.dispatchId })
    ]
    dock.update()
    const retry = screen.getByRole('button', { name: 'Retry' })
    retry.focus()
    fireEvent.click(retry)
    expect(await screen.findByText('Already stopped')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dismiss' })).toHaveFocus()
    expect(focus.since(before)).toEqual([])
    // Another Stop clears the focused final line, which nothing continues.
    fireEvent.click(screen.getByRole('button', { name: STOP_BUILDER }))
    await screen.findByText('Host busy')
    expect(screen.getByRole('button', { expanded: true })).toHaveFocus()
    expect(focus.since(before)).toEqual([])
  } finally {
    focus.restore()
  }
})

it('keeps Retry-to-failure focus stable across React.StrictMode replay, and Dismiss still clears it', async () => {
  const focus = recordListeners(document, ['focusin'])
  try {
    let before: ListenerEntry[] = []
    const { toggle, rejectLate } = await retryHeldOpen(
      () => {
        before = focus.live()
      },
      { strict: true }
    )
    await rejectLate()
    expect(screen.getByRole('button', { name: 'Retry' })).toHaveFocus()
    expect(focus.since(before)).toEqual([])
    const dismiss = screen.getByRole('button', { name: 'Dismiss' })
    dismiss.focus()
    const addsBeforeDismiss = focus.added()
    fireEvent.click(dismiss)
    await act(async () => {})
    expect(screen.queryByText('Connection dropped')).toBeNull()
    expect(toggle).toHaveFocus()
    expect(focus.added()).toBe(addsBeforeDismiss)
    expect(focus.since(before)).toEqual([])
  } finally {
    focus.restore()
  }
})

it('keeps Retry-to-settled focus stable across React.StrictMode replay', async () => {
  const focus = recordListeners(document, ['focusin'])
  try {
    let before: ListenerEntry[] = []
    const { toggle, resolveLate } = await retryHeldOpen(
      () => {
        before = focus.live()
      },
      { strict: true }
    )
    await resolveLate()
    expect(screen.queryByText('Connection dropped')).toBeNull()
    expect(toggle).toHaveFocus()
    expect(focus.since(before)).toEqual([])
  } finally {
    focus.restore()
  }
})

it('keeps Retry-to-already-stopped focus stable across React.StrictMode replay', async () => {
  const focus = recordListeners(document, ['focusin'])
  try {
    const dock = await failFirstStop({ strict: true })
    const before = focus.live()
    hoisted.rows = []
    hoisted.identities = [identity({ state: 'failed', settlement: 'settled:attempt-1' })]
    dock.update()
    const retry = screen.getByRole('button', { name: 'Retry' })
    retry.focus()
    fireEvent.click(retry)
    expect(await screen.findByText('Already stopped')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dismiss' })).toHaveFocus()
    expect(focus.since(before)).toEqual([])
  } finally {
    focus.restore()
  }
})
