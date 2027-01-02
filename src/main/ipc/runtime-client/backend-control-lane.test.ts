import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installBackendNotifications } from '../../backend/backend-notifications'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  isPhoneFinishSnoozed,
  setThreadNotificationSnooze
} from '../../runtime/push/notifications/thread-notification-snoozes'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'
import { Store } from '../../persistence/loading-store/store'
import { EventEmitter } from 'node:events'
import { MessageChannel } from 'node:worker_threads'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BackendPortRpc,
  type BackendPort,
  type BackendPortRpcCallOptions
} from '#shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL,
  BackendRuntimeControlInvokeParamsSchema,
  BackendRuntimeControlNotifyParamsSchema
} from '#shared/backend/backend-control-lane'
import {
  BACKEND_RUNTIME_CALL_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_RPC_LIMITS,
  BackendRuntimeCallParamsSchema,
  BackendRuntimeCoreIpcInvokeParamsSchema
} from '#shared/backend/backend-runtime-contract'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import { NOTIFICATION_FACTS, NOTIFICATION_PHONE } from '#shared/backend/backend-notifications'
import { createNotificationRequests } from '../notifications/backend-notification-requests'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../../window/app-window-registry'
import { createBackendCoreIpcForwarder } from './backend-core-ipc-forwarding'
import { createBackendShutdownCheckpointService } from './backend-shutdown-checkpoint'

const mocks = vi.hoisted(() => ({
  ipcHandles: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  ipcListeners: new Map<string, ((event: unknown, ...args: unknown[]) => void)[]>()
}))

vi.mock('electron', async () => {
  const { EventEmitter: EE } = await import('node:events')
  return {
    ipcMain: {
      handle: vi.fn((ch: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
        mocks.ipcHandles.set(ch, fn)
      }),
      on: vi.fn((ch: string, fn: (event: unknown, ...args: unknown[]) => void) => {
        const list = mocks.ipcListeners.get(ch) ?? []
        list.push(fn)
        mocks.ipcListeners.set(ch, list)
      }),
      removeListener: vi.fn(),
      removeHandler: vi.fn((ch: string) => {
        mocks.ipcHandles.delete(ch)
      }),
      removeAllListeners: vi.fn((ch: string) => {
        mocks.ipcListeners.delete(ch)
      })
    },
    BrowserWindow: { getAllWindows: () => [] },
    webContents: { fromId: () => null },
    powerMonitor: Object.assign(new EE(), { isOnBatteryPower: () => false })
  }
})

vi.mock('../../i18n/main-i18n', async () => {
  const { EventEmitter: EE } = await import('node:events')
  return { mainI18n: new EE(), translateMain: (_k: string, fb: string) => fb }
})

const nodePort = (p: MessageChannel['port1']): BackendPort => ({
  postMessage: (m) => p.postMessage(m),
  onMessage: (fn) => (p.on('message', fn), () => p.off('message', fn)),
  onClose: (fn) => (p.on('close', fn), () => p.off('close', fn)),
  close: () => p.close()
})

function registerFullWindow(id: number, windowKey: string) {
  const mainFrame = { id: `frame-${id}` }
  const wcEmitter = new EventEmitter()
  const winEmitter = new EventEmitter()
  const webContents = Object.assign(wcEmitter, {
    id,
    mainFrame,
    isDestroyed: () => false,
    getType: () => 'window',
    getURL: () => 'http://localhost:5173/index.html',
    isLoadingMainFrame: () => false,
    send: vi.fn()
  })
  const win = Object.assign(winEmitter, {
    id: id * 10,
    webContents,
    isDestroyed: () => false,
    isVisible: () => true,
    isFocused: () => true
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Registry and forwarders read only the supplied BrowserWindow subset.
  registerAppWindow(win as unknown as BrowserWindow, {
    kind: windowKey === MAIN_WINDOW_KEY ? 'main' : 'workspace',
    restore: 'none',
    windowKey
  })
  return { win, webContents, event: { sender: webContents, senderFrame: mainFrame } }
}

function createPairedRuntimePorts(
  onRuntimeCall?: (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>
) {
  const coreIpc = createBackendCoreIpcHost()
  const { port1, port2 } = new MessageChannel()
  const mainRpc = new BackendPortRpc(
    nodePort(port1),
    'desktop',
    async () => null,
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const backendRpc = new BackendPortRpc(
    nodePort(port2),
    'backend',
    async (method, params, signal) => {
      if (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD) {
        return coreIpc.invoke(BackendRuntimeCoreIpcInvokeParamsSchema.parse(params), signal)
      }
      if (method === BACKEND_RUNTIME_CONTROL_INVOKE_METHOD) {
        return coreIpc.invoke(BackendRuntimeControlInvokeParamsSchema.parse(params), signal)
      }
      if (method === BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD) {
        coreIpc.notify(BackendRuntimeControlNotifyParamsSchema.parse(params))
        return null
      }
      if (method === BACKEND_RUNTIME_CALL_METHOD && onRuntimeCall) {
        const req = BackendRuntimeCallParamsSchema.parse(params)
        return onRuntimeCall(req.method, req.params, signal)
      }
      throw new Error(`Unexpected method: ${method}`)
    },
    undefined,
    undefined,
    { limits: BACKEND_RUNTIME_RPC_LIMITS }
  )
  const client = {
    readRuntimeControl: mainRpc.call.bind(mainRpc),
    callRuntimeControl: (
      method: string,
      params: unknown,
      signal?: AbortSignal,
      options?: BackendPortRpcCallOptions
    ) => mainRpc.call(method, params, signal, options)
  }
  return {
    coreIpc,
    mainRpc,
    client,
    dispose() {
      backendRpc.close()
      mainRpc.close()
      coreIpc.dispose()
    }
  }
}

describe('backend runtime-control lane over paired MessagePorts', () => {
  beforeEach(() => {
    mocks.ipcHandles.clear()
    mocks.ipcListeners.clear()
    resetAppWindowRegistryForTests()
  })

  afterEach(() => {
    resetAppWindowRegistryForTests()
    vi.restoreAllMocks()
  })

  it('wakes a snoozed thread on a new question and keeps it awake across restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-snooze-'))
    const open = () =>
      new Store({
        dataFile: join(dir, 'orca-data.json'),
        profileStateAuthority: new ProfileStateSqliteAuthority(
          join(dir, 'profile-state.db'),
          'notifications'
        )
      })
    let store = open()
    const pair = createPairedRuntimePorts()
    const runtime = new OrcaRuntimeService(store)
    const stop = installBackendNotifications(
      { registrar: pair.coreIpc.registrar, runtime, store },
      async () => {}
    )
    const paneKey = 'pane'
    const snooze = { remainingMs: 60000, agent: 'codex', sentAt: 1 }
    const check = (agentState: 'waiting' | 'done') =>
      pair.client.callRuntimeControl(BACKEND_RUNTIME_CONTROL_INVOKE_METHOD, {
        channel: NOTIFICATION_FACTS,
        senderId: 0,
        args: [
          { source: 'agent-task-complete', paneKey, agentState, thread: { requests: ['new'] } }
        ]
      })
    try {
      setThreadNotificationSnooze(store, { paneKey, revision: 1, snooze })
      expect(await check('done')).toMatchObject({ phoneSnoozed: true })
      setThreadNotificationSnooze(store, { paneKey, revision: 2, snooze: null })
      expect(await check('done')).toMatchObject({ phoneSnoozed: false })
      setThreadNotificationSnooze(store, { paneKey, revision: 3, snooze })
      expect(await check('waiting')).toMatchObject({ phoneSnoozed: false })
      expect(setThreadNotificationSnooze(store, { paneKey, revision: 3, snooze }).applied).toBe(
        false
      )
      await store.flushPendingAsync()
      await store.freezeWritesAsync()
      store = open()
      expect(store.getUI().threadNotificationSnoozes?.[paneKey]).toMatchObject({
        revision: 3,
        cleared: true
      })
      expect(isPhoneFinishSnoozed(store, paneKey, { state: 'done' })).toBe(false)
    } finally {
      stop()
      pair.dispose()
      await store.freezeWritesAsync()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps a newer phone question when an earlier answer reaches the core after reconnect', async () => {
    const pair = createPairedRuntimePorts()
    const requests = createNotificationRequests(pair.client)
    const runtime = new OrcaRuntimeService()
    const phone = runtime.parts.events.mobileNotifications
    const dir = await mkdtemp(join(tmpdir(), 'orca-phone-'))
    const settled = Promise.withResolvers<void>()
    const stop = installBackendNotifications(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only notification facts use the store.
      { registrar: pair.coreIpc.registrar, runtime, store: {} as Store },
      async () => settled.resolve()
    )
    const scope = {
      executionHostId: 'local',
      workspaceId: 'ws',
      workspaceKind: 'folder',
      wslDistro: null
    } as const
    const origin = (sequence: number) => ({
      scope,
      sessionId: 'chat',
      journalCursor: { epoch: 'e', sequence }
    })
    const raise = (id: string, sequence: number) =>
      phone.dispatch({
        type: 'notification',
        source: 'agent-task-complete',
        title: id,
        body: '',
        notificationId: id,
        structuredOrigin: { ...origin(sequence), cause: { kind: 'prompt', promptId: id } }
      })
    try {
      phone.configureDismissalStore(dir)
      raise('first', 5)
      const answer = { ...origin(10), pendingPromptIds: [] }
      requests.send({ method: 'reconcileStructuredPromptAttention', args: [answer] })
      raise('second', 20)
      requests.connectionChanged(true)
      await settled.promise
      expect(phone.liveDeliveries().map((d) => d.notificationId)).toEqual(['second'])
    } finally {
      stop()
      requests.dispose()
      pair.dispose()
      await phone.closeDismissals()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('only delivers still-unread owner work after a lost reply and forwards offline retirement', async () => {
    const pair = createPairedRuntimePorts()
    const requests = createNotificationRequests(pair.client)
    const interrupted = Promise.withResolvers<void>()
    const retired = Promise.withResolvers<string>()
    const shown: string[] = []
    const dispatch = (id: string) =>
      requests.dispatch(
        { source: 'agent-task-complete', notificationId: id },
        Promise.resolve({
          dispatch: () => {
            shown.push(id)
            return { delivered: true }
          }
        }),
        (request) => request
      )
    let first = true
    pair.coreIpc.registrar.handle(NOTIFICATION_FACTS, (_event, request) => {
      if (first) {
        first = false
        interrupted.resolve()
        throw new Error('lost backend')
      }
      return {
        owner: request.notificationId !== 'teammate',
        workspace: null,
        bot: false,
        phoneSnoozed: false,
        slack: false
      }
    })
    pair.coreIpc.registrar.on(NOTIFICATION_PHONE, (_event, message) =>
      retired.resolve(message.args[0])
    )
    try {
      requests.connectionChanged(true)
      const own = dispatch('own')
      await interrupted.promise
      requests.connectionChanged(false)
      const read = dispatch('read')
      const teammate = dispatch('teammate')
      requests.cancel((request) => request.notificationId === 'read')
      requests.send({ method: 'dismissMobileNotification', args: ['read'] })
      requests.connectionChanged(true)
      expect(await Promise.all([own, read, teammate, retired.promise])).toEqual([
        { delivered: true },
        { delivered: false, reason: 'already-read' },
        { delivered: false, reason: 'host-muted' },
        'read'
      ])
      expect(shown).toEqual(['own'])
    } finally {
      requests.dispose()
      pair.dispose()
    }
  })

  it('delivers settings, onboarding, cache, sort-order edits and final save in order while ordinary lane is full', async () => {
    const pair = createPairedRuntimePorts()
    const releases: (() => void)[] = []
    const arrivalOrder: string[] = []
    const mainWin = registerFullWindow(31, MAIN_WINDOW_KEY)

    pair.coreIpc.registrar.handle('automations:snapshotWorkspaceName', () => {
      return new Promise<string>((resolve) => {
        releases.push(() => resolve('done'))
      })
    })
    for (const ch of [
      'settings:set',
      'onboarding:update',
      'cache:setGitHub',
      'worktrees:persistSortOrder'
    ]) {
      pair.coreIpc.registrar.handle(ch, () => {
        arrivalOrder.push(ch)
        return { ok: true }
      })
    }
    pair.coreIpc.registrar.handle(BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL, () => {
      arrivalOrder.push('final-save')
      return { ok: true }
    })

    const coreForwarder = createBackendCoreIpcForwarder(pair.client, {
      trackSender: () => {},
      getBackendIncarnation: () => 'inc-1'
    })
    coreForwarder.register()
    const checkpoints = createBackendShutdownCheckpointService(pair.client)

    try {
      const heldOrdinary = Array.from({ length: 256 }, () =>
        mocks.ipcHandles.get('automations:snapshotWorkspaceName')!(mainWin.event)
      )
      await vi.waitFor(() => expect(releases).toHaveLength(256))

      const results = await Promise.all([
        mocks.ipcHandles.get('settings:set')!(mainWin.event, {}),
        mocks.ipcHandles.get('onboarding:update')!(mainWin.event, {}),
        mocks.ipcHandles.get('cache:setGitHub')!(mainWin.event, {}),
        mocks.ipcHandles.get('worktrees:persistSortOrder')!(mainWin.event, {}),
        checkpoints.stage({ sessions: [], ui: {} }, MAIN_WINDOW_KEY, {
          windowKey: MAIN_WINDOW_KEY,
          webContentsId: mainWin.webContents.id
        }).durable
      ])
      expect(results).toEqual([
        { ok: true },
        { ok: true },
        { ok: true },
        { ok: true },
        { ok: true }
      ])
      expect(arrivalOrder).toEqual([
        'settings:set',
        'onboarding:update',
        'cache:setGitHub',
        'worktrees:persistSortOrder',
        'final-save'
      ])

      for (const release of releases) {
        release()
      }
      await Promise.all(heldOrdinary)
    } finally {
      coreForwarder.dispose()
      pair.dispose()
    }
  })

  it('delivers an edit queued ahead of the final save in order when the control lane itself is full', async () => {
    const pair = createPairedRuntimePorts()
    const releases: (() => void)[] = []
    const arrivalOrder: string[] = []
    const mainWin = registerFullWindow(33, MAIN_WINDOW_KEY)

    pair.coreIpc.registrar.handle('session:get', () => {
      return new Promise<string>((resolve) => {
        releases.push(() => resolve('held'))
      })
    })
    pair.coreIpc.registrar.handle('session:patch', () => {
      arrivalOrder.push('session:patch')
      return { ok: true }
    })
    pair.coreIpc.registrar.handle(BACKEND_SHUTDOWN_CHECKPOINT_CHANNEL, () => {
      arrivalOrder.push('final-save')
      return { ok: true }
    })

    const coreForwarder = createBackendCoreIpcForwarder(pair.client, {
      trackSender: () => {},
      getBackendIncarnation: () => 'inc-1'
    })
    coreForwarder.register()
    const checkpoints = createBackendShutdownCheckpointService(pair.client)

    try {
      const heldControl = Array.from({ length: 256 }, () =>
        mocks.ipcHandles.get('session:get')!(mainWin.event)
      )
      await vi.waitFor(() => expect(releases).toHaveLength(256))

      const queuedEdit = mocks.ipcHandles.get('session:patch')!(mainWin.event, { key: 'v' })
      const finalSave = checkpoints.stage({ sessions: [], ui: {} }, MAIN_WINDOW_KEY, {
        windowKey: MAIN_WINDOW_KEY,
        webContentsId: mainWin.webContents.id
      })

      for (const release of releases) {
        release()
      }
      await Promise.all(heldControl)
      await expect(Promise.all([queuedEdit, finalSave.durable])).resolves.toEqual([
        { ok: true },
        { ok: true }
      ])
      expect(arrivalOrder).toEqual(['session:patch', 'final-save'])
    } finally {
      coreForwarder.dispose()
      pair.dispose()
    }
  })
})
