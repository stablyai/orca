import { afterEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { ReactElement } from 'react'
import { useAppStore } from '@/store/index'
import { openWorkerDockRow } from './worker-dock-open'
import type { WorkerDockRowView } from './WorkerDockRow'

const mocks = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    info: vi.fn(),
    custom: vi.fn(),
    dismiss: vi.fn(),
    getToasts: () => []
  }
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: mocks.call
}))

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.clearAllMocks()
})

// m4-air's reviewer that failed creating its worktree: the disk was full, so it never had a chat or terminal.
const failed: WorkerDockRowView = {
  kind: 'worker',
  id: 'ctx_d789c09e4746',
  dispatchId: 'ctx_d789c09e4746',
  source: 'orca_session_id:coordinator',
  name: 'Design reviewer',
  title: 'Design review',
  model: null,
  state: 'failed',
  changedAt: 1,
  startedAt: 1,
  reason: "Preparing worktree\nerror: failed to open file 'session.ts': No space left on device",
  settlement: 'failed:2026-11-29T03:15:50.460Z',
  resultId: null,
  stoppable: false,
  ownerActionsAvailable: true
}

/** Each host's answer to the party open/lookup; any other call answers nothing. */
function hosts(answer: (target: { kind: string }) => object): void {
  mocks.call.mockImplementation(async (target: { kind: string }, method: string) =>
    method === 'orchestration.partyOpen' || method === 'orchestration.partyLocation'
      ? answer(target)
      : {}
  )
}

// Every "nothing to open" answer a host gives for an ended worker: never started, chat removed,
// terminal exited, and started on a paired server that has nothing either.
it.each([
  ['never started', () => ({ location: null })],
  ['chat removed', () => ({ location: null, lost: 'chat' })],
  ['terminal exited', () => ({ location: null, lost: 'terminal' })],
  [
    'paired server has nothing',
    (target: { kind: string }) =>
      target.kind === 'local' ? { location: null, pairedServer: 'env_m4' } : { location: null }
  ]
])('an ended worker with nothing to open shows how it ended: %s', async (_case, answer) => {
  useAppStore.setState({
    runtimeEnvironmentCatalogHydrated: true,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the open reads only id and name.
    runtimeEnvironments: [{ id: 'env_m4', name: 'm4-air' }] as unknown as ReturnType<
      typeof useAppStore.getState
    >['runtimeEnvironments']
  })
  hosts(answer)
  const clear = vi.fn()
  openWorkerDockRow(failed, { kind: 'local' }, clear)
  await vi.waitFor(() => expect(toast.custom).toHaveBeenCalled())
  const render = vi.mocked(toast.custom).mock.calls[0]?.[0] as unknown as () => ReactElement
  const card = render().props as {
    title?: string
    detail?: string
    action?: { run: () => void }
  }
  expect(card.title).toBe('Design reviewer failed')
  expect(card.detail).toContain('No space left on device')
  card.action?.run()
  expect(clear).toHaveBeenCalledWith(failed)
  expect(toast.error).not.toHaveBeenCalled()
})

// A local worker that finished and whose terminal Orca closed: says it finished, nothing to clear.
it('a finished worker whose terminal was closed says it finished', async () => {
  hosts(() => ({ location: null, lost: 'terminal' }))
  openWorkerDockRow(
    { ...failed, state: 'saving', reason: null, settlement: null },
    { kind: 'local' },
    vi.fn()
  )
  await vi.waitFor(() => expect(toast.custom).toHaveBeenCalled())
  const render = vi.mocked(toast.custom).mock.calls[0]?.[0] as unknown as () => ReactElement
  const card = render().props as { title?: string; detail?: string; action?: unknown }
  expect(card.title).toBe('Design reviewer finished')
  expect(card.detail).toBeUndefined()
  expect(card.action).toBeUndefined()
  expect(toast.error).not.toHaveBeenCalled()
})

// A running worker its host can't place is a lookup miss and still says so.
it("keeps the can't-find notice for a running worker", async () => {
  hosts(() => ({ location: null }))
  openWorkerDockRow({ ...failed, state: 'running', settlement: null }, { kind: 'local' }, vi.fn())
  await vi.waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining("Orca can't find where this agent is running")
    )
  )
  expect(toast.custom).not.toHaveBeenCalled()
})
