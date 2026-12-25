import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { ipcHandles, ipcListeners, windows, findWin } = vi.hoisted(() => {
  const wins = new Map<
    number,
    {
      windowKey: string
      webContentsId: number
      window: {
        isDestroyed: () => boolean
        webContents: {
          id: number
          isDestroyed: () => boolean
          send: ReturnType<typeof vi.fn<(...a: unknown[]) => void>>
        }
      }
    }
  >()
  return {
    ipcHandles: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
    ipcListeners: new Map<string, ((event: unknown, ...args: unknown[]) => void)[]>(),
    windows: wins,
    findWin: (key: string) => [...wins.values()].find((w) => w.windowKey === key) ?? null
  }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: (ch: string, fn: (event: unknown, ...args: unknown[]) => unknown) =>
      ipcHandles.set(ch, fn),
    on: (ch: string, fn: (event: unknown, ...args: unknown[]) => void) =>
      ipcListeners.set(ch, [...(ipcListeners.get(ch) ?? []), fn]),
    removeHandler: (ch: string) => ipcHandles.delete(ch),
    removeAllListeners: (ch: string) => ipcListeners.delete(ch)
  },
  BrowserWindow: { getAllWindows: () => [...windows.values()].map((w) => w.window) },
  webContents: { fromId: (id: number) => windows.get(id)?.window.webContents ?? null },
  shell: { trashItem: async () => {} }
}))
vi.mock('../../window/app-window-registry', () => ({
  appWindowByKey: findWin,
  appWindowOfKind: () => null,
  focusedFullWindow: () => [...windows.values()][0] ?? null,
  fullAppWindows: () => [...windows.values()],
  mainWindowWebContents: () => findWin('main')?.window.webContents ?? null,
  windowOfSender: (sender: { id: number }) => windows.get(sender.id) ?? null
}))
vi.mock('../../window/app-window-routing', () => ({
  ownerOfTab: () => 'main',
  sendToAllFullWindows: (ch: string, ...args: unknown[]) =>
    windows.forEach((e) => e.window.webContents.send(ch, ...args)),
  sendToMainWindow: (ch: string, ...args: unknown[]) =>
    findWin('main')?.window.webContents.send(ch, ...args)
}))
vi.mock('../../window/window-title-status', () => ({
  notifyWindowTitleAgentStatusEvent: vi.fn(),
  clearWindowTitleAgentStatus: vi.fn()
}))

import {
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BackendRuntimeControlNotifyParamsSchema
} from '../../../shared/backend/backend-control-lane'
import {
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BackendRuntimeCoreIpcInvokeParamsSchema
} from '../../../shared/backend/backend-runtime-contract'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { buildBody, postHookEvent } from '../../agent-hooks/server/testing/server.test-fixtures'
import { createBackendCoreIpcHost } from '../../backend/backend-core-ipc-host'
import {
  installBackendAgentStatusPublisher,
  registerBackendCoreIpcHandlers
} from '../../backend/backend-core-ipc-registration'
import {
  clearClosedMainEffectDelegateState,
  resetClosedMainEffectDelegateForTests
} from '../../startup/main-window/closed-main-effect-delegate'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { Store } from '../../persistence/loading-store/store'
import type { StatsCollector } from '../../stats/collector'
import { createBackendCoreIpcForwarder } from './backend-core-ipc-forwarding'
import { createBackendRuntimeForwarder } from './backend-runtime-forwarding'

const PANE_1 = 'tab-1:11111111-1111-4111-8111-111111111111'
const PANE_2 = 'tab-2:22222222-2222-4222-8222-222222222222'

function createMockWindow(windowKey: string, id: number) {
  const send = vi.fn<(...args: unknown[]) => void>()
  const sender = Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => false,
    mainFrame: { id: `m-${id}` },
    send
  })
  const entry = {
    windowKey,
    webContentsId: id,
    window: { isDestroyed: () => false, webContents: sender }
  }
  windows.set(id, entry)
  return { ...entry, sender, event: { sender, senderFrame: sender.mainFrame } }
}

describe('backend agentStatus IPC & hook intake routing', () => {
  const cleanups: (() => void)[] = []
  let tempDir = ''

  afterEach(() => {
    cleanups.toReversed().forEach((fn) => fn())
    cleanups.length = 0
    agentHookServer.stop()
    resetClosedMainEffectDelegateForTests()
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true })
    }
    vi.restoreAllMocks()
  })

  it('routes live hooks, observeOnly, closedMainEffectDelegate, FIFO drop/interrupt, and main-only listVerdicts', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-backend-agent-status-'))
    ipcHandles.clear()
    ipcListeners.clear()
    windows.clear()
    resetClosedMainEffectDelegateForTests()
    await agentHookServer.start({
      env: 'production',
      userDataPath: tempDir,
      endpointNamespace: 'dev-test-ns',
      statusHooksEnabled: true
    })
    const applyAgentListUpdate = vi.fn()
    const setAgentListPublication = vi.fn()
    const ingestSyntheticTitleFrame = vi.fn()
    let cleanupSenderCb: ((id: number) => void) | undefined
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime stub implements only the members agentStatus handlers call.
    const runtime = {
      getAgentStatusTerminalHandleForPaneKey: () => undefined,
      getAgentStatusOrchestrationContextForPaneKey: () => undefined,
      getTerminalProcessIncarnation: () => undefined,
      getLaunchStatementForPaneKey: () => undefined,
      ptyOfStatusPane: () => null,
      terminalWorkerRestartOffers: { list: () => [] },
      agentList: { apply: applyAgentListUpdate, set: setAgentListPublication },
      ingestSyntheticTitleFrame,
      getTrackedPtyTitle: () => null
    } as unknown as OrcaRuntimeService
    const coreIpcHost = createBackendCoreIpcHost()
    const callRuntimeControl = async (method: string, params: unknown, signal?: AbortSignal) =>
      method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD
        ? coreIpcHost.invoke(
            BackendRuntimeCoreIpcInvokeParamsSchema.parse(params),
            signal ?? new AbortController().signal
          )
        : method === BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD
          ? (coreIpcHost.notify(BackendRuntimeControlNotifyParamsSchema.parse(params)), null)
          : null
    const forwarder = createBackendRuntimeForwarder({ callRuntimeControl })
    const coreForwarder = createBackendCoreIpcForwarder(
      { callRuntimeControl },
      { trackSender: () => {}, getBackendIncarnation: () => 'inc-1' }
    )
    let inFlightHostSends = 0
    let maxInFlightHostSends = 0
    let holdHostSend: Promise<void> | null = null
    const hostSend = async (senderId: number | null, channel: string, args: unknown[]) => {
      inFlightHostSends += 1
      maxInFlightHostSends = Math.max(maxInFlightHostSends, inFlightHostSends)
      try {
        await holdHostSend
        await forwarder.handleRuntimeControl(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, {
          op: 'send',
          senderId,
          channel,
          args
        })
      } finally {
        inFlightHostSends -= 1
      }
    }
    cleanups.push(
      () => coreForwarder.dispose(),
      () => forwarder.dispose(),
      () => coreIpcHost.dispose()
    )
    installBackendAgentStatusPublisher({
      runtime,
      agentHookServer,
      hostSend,
      registerCleanup: (fn) => cleanups.push(() => void fn({ failed: false }))
    })
    registerBackendCoreIpcHandlers({
      registrar: coreIpcHost.registrar,
      userDataPath: tempDir,
      runtime,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers under test never read the store beyond getFolderWorkspaces.
      store: { getFolderWorkspaces: () => [] } as unknown as Store,
      services: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stats collector is unused by agentStatus handlers.
        stats: { getSummary: () => ({}) } as unknown as StatsCollector,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: automations service is unused by agentStatus handlers.
        automations: {} as never,
        getAdditionalCodexHomePaths: () => []
      },
      hasLiveDesktopRenderer: () => true,
      hostSend,
      hostTrash: async () => {},
      onSenderCleanupRegistered: (cb) => {
        cleanupSenderCb = cb
      }
    })
    coreForwarder.register()

    const mainWin = createMockWindow('main', 1)
    const popoutWin = createMockWindow('popout-1', 2)
    const post = (body: Record<string, unknown>, paneKey: string, tabId: string) =>
      postHookEvent(agentHookServer, buildBody(body, { paneKey, tabId, worktreeId: 'wt-1' }))
    const sent = (win: ReturnType<typeof createMockWindow>) =>
      win.sender.send.mock.calls.filter(([c]) => c === 'agentStatus:set').map(([, p]) => p)
    const getSnapshot = ipcHandles.get('agentStatus:getSnapshot')!
    const liveKeys = async (ev: unknown) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getSnapshot returns AgentStatusIpcPayload rows.
      ((await getSnapshot(ev)) as { paneKey: string; providerSessionOnly?: boolean }[])
        .filter((r) => !r.providerSessionOnly)
        .map((r) => r.paneKey)

    const r1 = await post(
      { hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: 'ship' },
      PANE_1,
      'tab-1'
    )
    expect(r1.status).toBe(204)
    await new Promise((r) => setTimeout(r, 0))
    expect(maxInFlightHostSends).toBeLessThanOrEqual(1)
    expect(sent(mainWin)[0]).toMatchObject({ paneKey: PANE_1, state: 'working' })
    expect(sent(mainWin)[0]).not.toHaveProperty('observeOnly')
    expect(sent(popoutWin)[0]).toMatchObject({
      paneKey: PANE_1,
      state: 'working',
      observeOnly: true
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getSnapshot returns AgentStatusIpcPayload rows.
    const snap = (await getSnapshot(mainWin.event)) as {
      paneKey: string
      receivedAt: number
      stateStartedAt: number
    }[]
    expect(snap[0]).not.toHaveProperty('observeOnly')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getSnapshot returns AgentStatusIpcPayload rows.
    expect(((await getSnapshot(popoutWin.event)) as Record<string, unknown>[])[0]).toMatchObject({
      paneKey: PANE_1,
      observeOnly: true
    })
    expect(
      await ipcHandles.get('agentStatus:inferInterrupt')!(mainWin.event, {
        paneKey: PANE_1,
        baselineUpdatedAt: snap[0].receivedAt,
        baselineStateStartedAt: snap[0].stateStartedAt,
        baselinePrompt: 'ship',
        baselineAgentType: 'claude',
        intent: 'ctrl-c'
      })
    ).toBe(true)

    await post(
      { hook_event_name: 'UserPromptSubmit', session_id: 's2', prompt: 't2' },
      PANE_2,
      'tab-2'
    )
    ipcListeners.get('agentStatus:drop')?.forEach((fn) => fn(mainWin.event, PANE_1))
    expect(await liveKeys(mainWin.event)).toEqual([PANE_2])

    // A push still queued behind an in-flight send must not resurrect a dismissed row.
    const held = Promise.withResolvers<void>()
    holdHostSend = held.promise
    mainWin.sender.send.mockClear()
    await post(
      { hook_event_name: 'UserPromptSubmit', session_id: 's3', prompt: 'a' },
      PANE_1,
      'tab-1'
    )
    await post(
      { hook_event_name: 'PreToolUse', session_id: 's3', tool_name: 'Bash' },
      PANE_1,
      'tab-1'
    )
    ipcListeners.get('agentStatus:drop')?.forEach((fn) => fn(mainWin.event, PANE_1))
    holdHostSend = null
    held.resolve()
    await new Promise((r) => setTimeout(r, 0))
    expect(sent(mainWin)).not.toContainEqual(expect.objectContaining({ paneKey: PANE_1 }))

    windows.delete(mainWin.webContentsId)
    popoutWin.sender.send.mockClear()
    await post({ hook_event_name: 'Stop', session_id: 's2' }, PANE_2, 'tab-2')
    await new Promise((r) => setTimeout(r, 0))
    expect(sent(popoutWin)).toEqual([
      expect.objectContaining({ paneKey: PANE_2, state: 'working', ownerWindowClosed: true }),
      expect.objectContaining({ paneKey: PANE_2, state: 'done', ownerWindowClosed: true })
    ])
    clearClosedMainEffectDelegateState()

    ipcListeners.get('agentStatus:dropByTabPrefix')?.forEach((fn) => fn(popoutWin.event, 'tab-2'))
    expect(await liveKeys(popoutWin.event)).toEqual([])
    windows.set(mainWin.webContentsId, mainWin)
    ipcListeners
      .get('agentStatus:listVerdicts')
      ?.forEach(
        (fn) => (
          fn(popoutWin.event, { kind: 'reset', publication: { publishedAt: 1, verdicts: {} } }),
          fn(mainWin.event, { kind: 'reset', publication: { publishedAt: 1, verdicts: {} } })
        )
      )
    expect(applyAgentListUpdate).toHaveBeenCalledTimes(1)
    cleanupSenderCb?.(mainWin.sender.id)
    expect(setAgentListPublication).toHaveBeenCalledWith(null)
  })
})
