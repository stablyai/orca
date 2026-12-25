// A start its sleeping recipe VM refused was never sent on: it goes once the VM's server answers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { provideServerLayoutApplyRoutes } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import {
  _resetLayoutFramePositionForTests,
  beginLayoutFramePositions,
  noteLayoutFrameEpoch,
  noteLayoutFramePosition
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import type { EphemeralVmWorkspaceRuntime } from '@/store/slices/ephemeral-vm/ephemeral-vm-lifecycle'
import {
  runtimeEnvironmentStatusFromSnapshot,
  uncheckedRuntimeHostStatusSnapshot
} from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../../../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { onPaneAttachMiss } from '../attach/main-pane-attach-miss'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { defersToMainPaneStart, startPaneThroughMainThenAttach } from './main-pane-start-request'

const seams = vi.hoisted((): { attached: () => void; reopenHeld?: () => Promise<unknown> } => ({
  attached: vi.fn()
}))
vi.mock('../reattach/deferred-session-reattach-connect', () => ({
  startDeferredSessionReattach: () => seams.attached()
}))
vi.mock('./newer-daemon-hold-pane', () => ({
  holdForNewerDaemon: (_session: unknown, _ptyId: string, reopen: () => Promise<unknown>) => {
    seams.reopenHeld = reopen
  }
}))

const ENV = 'env-vm'
const WORKSPACE = 'folder:fw-vm'
const LEAF = '11111111-1111-4111-8111-111111111111'
const PANE_KEY = `tab-1:${LEAF}`
const ASLEEP = 'runtime_environment_asleep'
const WAKING = 'runtime_environment_waking'
const VM_WAIT_MS = 180_000
const STATUS: RuntimeStatus = {
  runtimeId: 'boot-1',
  rendererGraphEpoch: 0,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
  minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
}

const initialState = useAppStore.getState()
const errors = new Set<string>()
let server: { refuses: string } | 'silent' | 'starts' = 'starts'
let replyFrameSeq: number | undefined
let commands: string[] = []
let timeOutCall = (): void => {}
let sequence = 0
let stopRoutes = (): void => {}
let session: ConnectPanePtySession

function setHost(answers: boolean, runtimeId = 'boot-1'): void {
  const unchecked = uncheckedRuntimeHostStatusSnapshot(
    { environmentId: ENV, pairingRevision: 1 },
    ++sequence
  )
  const entry = runtimeEnvironmentStatusFromSnapshot({
    ...unchecked,
    status: { ...STATUS, runtimeId },
    verification: answers ? 'verified' : 'unavailable'
  })
  useAppStore.setState({ runtimeStatusByEnvironmentId: new Map([[ENV, entry]]) })
}

function setVm(status: EphemeralVmWorkspaceRuntime['status']): void {
  const vm = { id: 'vm-1', workspaceId: WORKSPACE, runtimeEnvironmentId: ENV, canSuspend: true }
  useAppStore.setState({ ephemeralVmRuntimesByWorkspaceId: { [WORKSPACE]: { ...vm, status } } })
}

function bindPane(ptyId: string | null): void {
  useAppStore.setState({
    terminalPaneStartsByPaneKey: ptyId ? {} : { [PANE_KEY]: { status: 'sleeping' } },
    terminalLayoutsByTabId: {
      'tab-1': {
        root: { type: 'leaf', leafId: LEAF },
        activeLeafId: LEAF,
        expandedLeafId: null,
        ptyIdsByLeafId: ptyId ? { [LEAF]: ptyId } : {}
      }
    }
  })
}

function showFrame(epoch: string, seq: number, ptyId: string | null): void {
  noteLayoutFrameEpoch(epoch, ENV)
  bindPane(ptyId)
  noteLayoutFramePosition(seq, ENV)
}

function closePane(): void {
  session.disposed = true
  session.waitTeardowns.splice(0).forEach((teardown) => teardown())
}

const settle = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)
const reattach = (): Promise<boolean> => {
  seams.attached()
  return Promise.resolve(true)
}
const today = (): Promise<string | null> => Promise.resolve(null)

const CALLERS: { name: string; start: () => void }[] = [
  { name: 'startOnView', start: () => defersToMainPaneStart(session, () => seams.attached()) },
  {
    name: 'startOnFirstView',
    start: () => onPaneAttachMiss(session, { state: 'sleeping' }, reattach)
  },
  {
    name: 'startHeldPaneThroughMain',
    start: () => {
      bindPane('pty-old')
      onPaneAttachMiss(session, { state: 'held' }, reattach)
      void seams.reopenHeld?.()
    }
  },
  {
    name: 'startPaneThroughMainThenAttach',
    start: () => void startPaneThroughMainThenAttach(session, today)
  }
]

async function startRefused(start: () => void, code = ASLEEP): Promise<void> {
  server = { refuses: code }
  start()
  await settle()
  expect(commands).toEqual(['startPane'])
  setHost(false)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.mocked(seams.attached).mockClear()
  seams.reopenHeld = undefined
  errors.clear()
  commands = []
  replyFrameSeq = undefined
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        call: async (call: { method: string; params?: { command: { type: string } } }) => {
          if (call.method === 'status.get') {
            return { id: 'status', ok: true, result: STATUS }
          }
          commands.push(call.params?.command.type ?? call.method)
          if (server === 'silent') {
            await new Promise<void>((resolve) => {
              timeOutCall = resolve
            })
            const error = { code: 'remote_runtime_unavailable', message: 'timed out' }
            return { id: 'apply', ok: false, error }
          }
          if (server !== 'starts') {
            const error = { code: server.refuses, message: server.refuses }
            return { id: 'apply', ok: false, error }
          }
          if (replyFrameSeq === undefined) {
            bindPane('pty-new')
          }
          const result = { ok: true, result: {}, frameSeq: replyFrameSeq }
          return { id: 'apply', ok: true, result }
        }
      }
    }
  })
  useAppStore.setState({
    ...initialState,
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'fw-vm', name: 'VM', executionHostId: `runtime:${ENV}` })
    ]
  })
  bindPane(null)
  // The entry from before the sleep still reads reachable.
  setHost(true)
  setVm('suspended')
  stopRoutes = provideServerLayoutApplyRoutes(ENV, () => ({
    environmentId: ENV,
    serverTabId: (id) => id,
    desktopTabId: (id) => id,
    redraw: () => {}
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies every session field the start path reads.
  session = {
    pane: { id: 1, leafId: LEAF },
    deps: {
      tabId: 'tab-1',
      worktreeId: WORKSPACE,
      restoredPtyIdByLeafId: {},
      isVisibleRef: { current: true },
      onPtyErrorRef: { current: (_pane: number, message: string) => errors.add(message) },
      onPtyErrorClearedRef: { current: (_pane: number, message: string) => errors.delete(message) }
    },
    cacheKey: PANE_KEY,
    disposed: false,
    runtimeEnvironmentId: ENV,
    waitTeardowns: [],
    resetFreshSpawnFollowOutput: () => {}
  } as unknown as ConnectPanePtySession
})

afterEach(() => {
  closePane()
  stopRoutes()
  _resetLayoutFramePositionForTests()
  useAppStore.setState(initialState)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe.each(CALLERS)('$name', ({ start }) => {
  it.each([ASLEEP, WAKING])(
    'sends a start refused with %s again once and attaches',
    async (code) => {
      await startRefused(start, code)
      await settle(60_000)
      server = 'starts'
      setVm('running')
      setHost(true)
      await settle(VM_WAIT_MS)
      expect(commands).toEqual(['startPane', 'startPane'])
      expect(seams.attached).toHaveBeenCalledTimes(1)
      expect([...errors]).toEqual([])
      expect(session.waitTeardowns).toEqual([])
    }
  )

  it('shows one message when the woken server is silent', async () => {
    await startRefused(start)
    server = 'silent'
    setHost(true)
    await settle(20_000)
    timeOutCall()
    await settle()
    expect(commands).toHaveLength(2)
    expect([...errors]).toEqual(['The terminal could not start: call_failed'])
  })

  it('shows one message as soon as the wake fails', async () => {
    await startRefused(start, WAKING)
    setVm('resume_failed')
    await settle()
    expect(commands).toHaveLength(1)
    expect([...errors]).toEqual(['The terminal could not start: call_failed'])
  })

  it('shows one message when a VM that already failed to wake fails again', async () => {
    setVm('resume_failed')
    await startRefused(start, WAKING)
    useAppStore.getState().setEphemeralVmWorkspaceWaking(WORKSPACE, true)
    await settle(5_000)
    expect([...errors]).toEqual([])
    useAppStore.getState().setEphemeralVmWorkspaceWaking(WORKSPACE, false)
    await settle()
    expect(commands).toHaveLength(1)
    expect([...errors]).toEqual(['The terminal could not start: call_failed'])
  })

  it('shows one message when nothing wakes the VM', async () => {
    await startRefused(start)
    await settle(VM_WAIT_MS - 1)
    expect([...errors]).toEqual([])
    await settle(1)
    expect(commands).toHaveLength(1)
    expect([...errors]).toEqual(['The terminal could not start: call_failed'])
  })

  it('ends the wait with its pane', async () => {
    await startRefused(start)
    closePane()
    expect(vi.getTimerCount()).toBe(0)
    server = 'starts'
    setHost(true)
    await settle()
    expect(commands).toHaveLength(1)
    expect([...errors]).toEqual([])
  })
})

it('sends nothing for another view during the wait, and starts on the next view after it', async () => {
  await startRefused(CALLERS[0].start)
  expect(session.mainPaneStartOnReveal).toBeNull()
  setVm('resume_failed')
  await settle()
  server = 'starts'
  session.mainPaneStartOnReveal?.()
  await settle()
  expect(commands).toHaveLength(2)
  expect(seams.attached).toHaveBeenCalledTimes(1)
})

it('keeps one limit when the server answers while its VM still reads as waking', async () => {
  await startRefused(CALLERS[0].start)
  await settle(VM_WAIT_MS / 2)
  server = { refuses: WAKING }
  setHost(true)
  await settle()
  expect(commands).toHaveLength(2)
  await settle(VM_WAIT_MS / 2)
  expect(commands).toHaveLength(2)
  expect(errors.size).toBe(1)
})

it('never sends a start again after any other failure', async () => {
  await startRefused(CALLERS[0].start, 'remote_runtime_unavailable')
  setHost(true)
  await settle(VM_WAIT_MS)
  expect(commands).toHaveLength(1)
  expect(errors.size).toBe(1)
})

it.each(['before', 'after'])(
  'attaches the new terminal of a restarted server whose first frame comes %s its answer',
  async (order) => {
    beginLayoutFramePositions(ENV)
    showFrame('epoch-1', 40, null)
    await startRefused(CALLERS[0].start)
    server = 'starts'
    replyFrameSeq = 3
    if (order === 'before') {
      showFrame('epoch-2', 1, null)
      setHost(true, 'boot-2')
    } else {
      setHost(true, 'boot-2')
      // A frame of the old boot, then one received but not applied yet.
      showFrame('epoch-1', 40, null)
      noteLayoutFrameEpoch('epoch-2', ENV)
      await settle()
      expect(commands).toHaveLength(1)
      showFrame('epoch-2', 1, null)
    }
    await settle()
    expect(commands).toHaveLength(2)
    expect(seams.attached).not.toHaveBeenCalled()
    showFrame('epoch-2', 3, 'pty-new')
    await settle()
    expect(seams.attached).toHaveBeenCalledTimes(1)
    expect([...errors]).toEqual([])
  }
)
