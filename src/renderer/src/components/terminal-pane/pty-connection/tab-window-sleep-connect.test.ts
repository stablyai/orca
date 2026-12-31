import {
  appendPaneTerminalError,
  clearPaneAccountRefusal,
  clearPaneTerminalError,
  terminalErrorForPane,
  type TerminalErrorsByPaneId
} from '../errors/terminal-error-accumulation'
import type { TerminalPaneStart } from '@/store/terminals/terminal-state'
import { bindCaptureTransportOutputCallbacks } from './lifecycle/transport-output-callbacks'
import { installTerminalLaunchInputAttempt } from './startup/terminal-launch-input-attempt'
import { onPaneAttachMiss } from './attach/main-pane-attach-miss'
import { reattachRoutedPaneAfterStart } from './attach/routed-pane-restart-reattach'
import { offersPaneOwnerRetry } from './host-ownership/pane-owner-recovery'
import { defersToMainPaneStart } from './spawn/main-pane-start-request'
import { bindHandleReattachResult } from './reattach/reattach-result-handler'
import { showPaneTerminalEnded, waitsForMainPaneStart } from './spawn/main-pane-start-wait'
import { bindStartFreshSpawn } from './spawn/fresh-spawn-start'
import { installSpawnDeferredSleep } from './spawn/spawn-deferred-sleep'
import { resumeSleepingAgentSessionsForWorktree } from '@/lib/agent-session/resume/resume-sleeping-agent-session'
import { attachToMainResumedSleepPane } from './spawn/main-resumed-sleep-pane'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { followWorkspaceSleep } from '@/components/sidebar/workspace-actions/sleep/workspace-sleep-follower'
import { getPaneSpawnDeferral } from '@/lib/agent-session/resume/pane-spawn-deferral-registry'
import { wslBridgeOfflineMessage } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { PtyTransport } from '../pty-transport/pty-transport-types'
import type { ConnectPanePtySession } from './connect-pane-pty-session'
import { installRunDeferredConnect } from './run-deferred-connect'

vi.mock('./deferred-session-attach', () => ({ runDeferredSessionAttach: () => {} }))

const WT = 'repo-1::/work/wt-tab-window-sleep'
const LEAF_ID = '1b9e4c27-8a3d-4f60-b5e2-9c7d0a6f3e18'

function showTab(id: string, ptyId: string): void {
  const tab: TerminalTab = {
    id,
    ptyId,
    worktreeId: WT,
    title: 'zsh',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
  useAppStore.setState((state) => ({
    tabsByWorktree: { [WT]: [...(state.tabsByWorktree[WT] ?? []), tab] },
    ptyIdsByTabId: { ...state.ptyIdsByTabId, [id]: [ptyId] },
    terminalLayoutsByTabId: {
      ...state.terminalLayoutsByTabId,
      [id]: {
        root: { type: 'leaf', leafId: LEAF_ID },
        activeLeafId: LEAF_ID,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_ID]: ptyId }
      }
    }
  }))
}

function connectPane(tabId: string): ConnectPanePtySession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the connect gate reads only these fields.
  const session = {
    cacheKey: makePaneKey(tabId, LEAF_ID),
    connectFallbackTimer: null,
    connectStarted: false,
    disposed: false,
    waitTeardowns: [],
    cancelScheduledConnectFrame: () => {},
    transport: { getPtyId: () => null },
    deps: { worktreeId: WT, tabId, isVisibleRef: { current: true } },
    pane: { id: 1, leafId: LEAF_ID, terminal: { cols: 80, rows: 24, focus: () => {} } }
  } as unknown as ConnectPanePtySession
  installRunDeferredConnect(session)
  session.runDeferredConnect()
  return session
}

async function sleepWorkspace(): Promise<void> {
  followWorkspaceSleep({ worktreeId: WT, phase: 'started' })
  await followWorkspaceSleep({
    worktreeId: WT,
    phase: 'ended',
    slept: true,
    stoppedPtyIds: null,
    records: null
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('window', { api: { ownership: { windowKey: 'win-tabs', windowKind: 'tab' } } })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('holds only the panes a sleep stopped, each until its own resume', async () => {
  showTab('tab-a', 'pty-a')
  showTab('tab-b', 'pty-b')
  await sleepWorkspace()
  showTab('tab-added', 'pty-added')

  const [a, b, added] = ['tab-a', 'tab-b', 'tab-added'].map(connectPane)
  expect([a, b, added].map((pane) => pane?.connectStarted)).toEqual([false, false, true])
  expect(getPaneSpawnDeferral(makePaneKey('tab-a', LEAF_ID))?.reason).toBe('workspace_slept')

  getPaneSpawnDeferral(makePaneKey('tab-a', LEAF_ID))?.resume()
  expect([a, b].map((pane) => pane?.connectStarted)).toEqual([true, false])
})

it('connects a slept pane that comes back after its tab left this window', async () => {
  showTab('tab-moved', 'pty-moved')
  await sleepWorkspace()
  useAppStore.setState({ tabsByWorktree: { [WT]: [] } })
  showTab('tab-moved', 'pty-moved')

  expect(connectPane('tab-moved').connectStarted).toBe(true)
})

it('settles a refused wake once with the removed account reason instead of retrying', async () => {
  const tabId = 'tab-refused'
  showTab(tabId, 'pty-old')
  await sleepWorkspace()
  const session = connectPane(tabId)
  const failures: string[] = []
  const detail = "OpenCode account removed\nThis terminal's conversation was deleted with it."
  vi.stubGlobal('window', {
    api: {
      worktrees: {
        resumeSleptPane: async () => {
          throw new Error(
            `Error invoking remote method 'worktrees:resumeSleptPane': Error: ${detail}`
          )
        }
      }
    }
  })
  session.tabGeneration = useAppStore.getState().tabsByWorktree[WT]?.[0]?.generation ?? 0
  session.transportStreamGeneration = 0
  session.deps.onPtyErrorRef = { current: (_, message) => failures.push(message) }
  session.settlePaneAttachAttempt = (status) => failures.push(status)
  const result = await attachToMainResumedSleepPane(
    session,
    { worktreeId: WT, tabId, leafId: LEAF_ID },
    {
      agent: 'opencode',
      command: 'opencode',
      launchToken: 't',
      launchConfig: { agentArgs: '', agentEnv: {} },
      resumeProviderSession: { key: 'session_id', id: 'ses_1' },
      resumeOrigin: 'saved',
      useLiveEntry: false,
      hasSleepingRecord: true,
      sleepingRecordEntry: null
    },
    {}
  )
  expect(result).toBeNull()
  expect(failures).toEqual([expect.stringContaining(detail), 'failed'])
})

const UNREADABLE = "Couldn't read the OpenCode account"
const REMOVED = "OpenCode account removed\nThis terminal's conversation was deleted with it."

function mountTransport(): PtyTransport {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start paths under test read only the id.
  return { getPtyId: () => null } as unknown as PtyTransport
}

/** The pane's session with the real error list behind it, read as the pane shows it. */
function paneWithErrors(tabId: string) {
  const session = connectPane(tabId)
  let errors: TerminalErrorsByPaneId = {}
  session.tabGeneration = useAppStore.getState().tabsByWorktree[WT]?.[0]?.generation ?? 0
  session.transportStreamGeneration = 0
  session.transport = mountTransport()
  session.deps.paneTransportsRef = { current: new Map([[1, session.transport]]) }
  session.deps.onPtyErrorRef = {
    current: (id, message, options) =>
      (errors = appendPaneTerminalError(errors, id, message, options))
  }
  session.deps.onPtyErrorClearedRef = {
    current: (id, message) => (errors = clearPaneTerminalError(errors, id, message))
  }
  session.deps.onPaneStartedRef = {
    current: (id) => (errors = clearPaneAccountRefusal(errors, id))
  }
  Object.assign(session, {
    settlePaneAttachAttempt: () => {},
    createProcessExitState: () => ({}),
    reportRemoteRendererSerializerReady: () => {},
    syncHiddenRendererPtyDelivery: () => {},
    catchUpMode2031: () => {}
  })
  session.pane.terminal.onRender = () => ({ dispose: () => {} })
  installTerminalLaunchInputAttempt(session)
  bindCaptureTransportOutputCallbacks(session)
  return {
    session,
    started: () => session.captureTransportOutputCallbacks(() => {}, null).callbacks.onConnect(),
    shown: () => {
      const surface = terminalErrorForPane(null, errors, 1)
      return surface && { refusal: surface.accountRefusal?.reason ?? null, error: surface.error }
    }
  }
}

it('never covers a newer error or a live terminal with an earlier account refusal', () => {
  showTab('tab-elsewhere', 'pty-old')
  const { session, started, shown } = paneWithErrors('tab-elsewhere')
  const publish = (start?: TerminalPaneStart): void =>
    useAppStore.setState({
      terminalPaneStartsByPaneKey: start ? { [session.cacheKey]: start } : {}
    })
  session.deps.onPtyErrorRef?.current?.(1, 'an unrelated error')
  publish({ status: 'failed', reason: UNREADABLE })
  waitsForMainPaneStart(session, started)
  expect(shown()?.refusal).toBe('unreadable')

  // Another window starts it, which fails for another reason.
  publish({ status: 'starting' })
  publish({ status: 'failed', reason: 'spawn EACCES' })
  expect(shown()?.refusal).toBeNull()
  expect(shown()?.error).toContain('EACCES')
  expect(shown()?.error).not.toContain(UNREADABLE)

  publish({ status: 'failed', reason: UNREADABLE })
  publish()
  expect(shown()?.refusal).toBeNull()
  expect(shown()?.error).toContain('an unrelated error')
  expect(shown()?.error).not.toContain(UNREADABLE)
})

it('shows only what the last wake of a refused pane ended in', async () => {
  const tabId = 'tab-wakes'
  showTab(tabId, 'pty-old')
  await sleepWorkspace()
  const { session, shown } = paneWithErrors(tabId)
  const report = session.deps.onPtyErrorRef!.current
  let offeredWhenShown: boolean | undefined
  session.deps.onPtyErrorRef = {
    current: (...error) => {
      report(...error)
      offeredWhenShown ??= offersPaneOwnerRetry(session.transport)
    }
  }
  let answer = UNREADABLE
  vi.stubGlobal('window', {
    api: {
      worktrees: {
        resumeSleptPane: async () => {
          throw new Error(
            `Error invoking remote method 'worktrees:resumeSleptPane': Error: ${answer}`
          )
        }
      }
    }
  })
  await attachToMainResumedSleepPane(
    session,
    { worktreeId: WT, tabId, leafId: LEAF_ID },
    {
      agent: 'opencode',
      command: 'opencode',
      launchToken: 't',
      launchConfig: { agentArgs: '', agentEnv: {} },
      resumeProviderSession: { key: 'session_id', id: 'ses_1' },
      resumeOrigin: 'saved',
      useLiveEntry: false,
      hasSleepingRecord: true,
      sleepingRecordEntry: null
    },
    {}
  )
  expect(shown()?.refusal).toBe('unreadable')
  expect(offeredWhenShown).toBe(true)
  expect(session.transport.retryPaneOwner).toBeDefined()

  answer = REMOVED
  await session.transport.retryPaneOwner?.()
  expect(shown()?.refusal).toBe('removed')
  expect(shown()?.error).not.toContain(UNREADABLE)

  session.deps.onPtyErrorRef?.current?.(1, 'spawn EACCES')
  expect(shown()).toEqual({ refusal: null, error: 'spawn EACCES' })
})

it('offers Try again on a paired pane only where a retry is registered', () => {
  showTab('tab-paired', 'pty-old')
  const publish = (start?: TerminalPaneStart): void =>
    useAppStore.setState({
      terminalPaneStartsByPaneKey: start ? { [makePaneKey('tab-paired', LEAF_ID)]: start } : {}
    })
  const refused: TerminalPaneStart = { status: 'failed', reason: UNREADABLE }
  const offered = (start: (session: ConnectPanePtySession) => void) => {
    publish()
    const { session, shown } = paneWithErrors('tab-paired')
    session.runtimeEnvironmentId = 'env-1'
    session.transport.getRuntimeEnvironmentId = () => 'env-1'
    start(session)
    expect(shown()?.refusal).toBe('unreadable')
    return offersPaneOwnerRetry(session.transport)
  }

  expect
    .soft(
      offered((session) => {
        publish(refused)
        reattachRoutedPaneAfterStart(session, 'pty-old')
      })
    )
    .toBe(false)
  expect
    .soft(
      offered((session) => {
        reattachRoutedPaneAfterStart(session, 'pty-old')
        publish(refused)
      })
    )
    .toBe(false)
  expect(
    offered((session) => {
      publish(refused)
      defersToMainPaneStart(session, () => {})
    })
  ).toBe(true)
})

it.each(['offline, known', 'offline, late', 'local, answered', 'local, published'])(
  'attaches once after ten refused retries without piling up waiters (%s)',
  async (path) => {
    showTab('tab-refused-often', 'pty-old')
    const { session, shown } = paneWithErrors('tab-refused-often')
    const layout = useAppStore.getState().terminalLayoutsByTabId['tab-refused-often']!
    useAppStore.setState({
      terminalLayoutsByTabId: { 'tab-refused-often': { ...layout, ptyIdsByLeafId: {} } }
    })
    const publish = (start?: TerminalPaneStart): void =>
      useAppStore.setState({
        terminalPaneStartsByPaneKey: start ? { [session.cacheKey]: start } : {}
      })
    const refuse = (): void => publish({ status: 'failed', reason: UNREADABLE })
    let onStart = (): void => {}
    let starts = 0
    Object.assign(window.api, {
      runtime: {
        call: async () => {
          starts += 1
          onStart()
          return { ok: true, result: { ok: true, frameSeq: 0, result: {} } }
        }
      }
    })
    let registered = 0
    let armed: PtyTransport['retryPaneOwner']
    Object.defineProperty(session.transport, 'retryPaneOwner', {
      get: () => armed,
      set: (retry: PtyTransport['retryPaneOwner']) => {
        registered += 1
        armed = retry
      }
    })
    let attached = 0
    const reattach = async (): Promise<boolean> => {
      attached += 1
      return true
    }
    const offline = wslBridgeOfflineMessage('Ubuntu')
    if (path === 'local, published') {
      const connect = (): void => void reattach()
      refuse()
      defersToMainPaneStart(session, connect)
      // A pane may connect again with the same callback while it waits.
      defersToMainPaneStart(session, connect)
    } else if (path === 'local, answered') {
      onPaneAttachMiss(session, { state: 'failed', reason: UNREADABLE }, reattach)
    } else {
      if (path === 'offline, known') {
        publish({ status: 'failed', reason: offline })
      }
      onPaneAttachMiss(session, { state: 'failed', reason: offline }, reattach)
      publish({ status: 'failed', reason: offline })
      publish({ status: 'starting' })
      refuse()
    }

    for (let click = 1; click <= 10; click++) {
      const refusedBeforeReply = click % 2 === 0
      onStart = () => {
        publish({ status: 'starting' })
        if (refusedBeforeReply) {
          refuse()
        }
      }
      const outcome = session.transport.retryPaneOwner?.()
      await vi.advanceTimersByTimeAsync(0)
      if (!refusedBeforeReply) {
        refuse()
      }
      expect(await outcome).toBe('held')
      expect(starts).toBe(click)
    }
    expect(shown()?.refusal).toBe('unreadable')
    expect(offersPaneOwnerRetry(session.transport)).toBe(true)

    registered = 0
    publish({ status: 'starting' })
    refuse()
    expect.soft(registered).toBe(1)
    expect(attached).toBe(0)

    onStart = () => publish()
    expect(await session.transport.retryPaneOwner?.()).toBe(true)
    expect(starts).toBe(11)
    expect(attached).toBe(1)
    expect(shown()).toBeNull()
  }
)

it.each(['its retry', 'another window', 'a reconnect'])(
  'ends a refused paired start with its retry once the pane connects by %s',
  async (way) => {
    showTab('tab-paired', 'pty-old')
    const { session, started, shown } = paneWithErrors('tab-paired')
    session.runtimeEnvironmentId = 'env-1'
    session.transport.getRuntimeEnvironmentId = () => 'env-1'
    const recovered: unknown[] = []
    session.transport.retryRecovery = (askedByUser) => recovered.push(askedByUser) > 0
    const publish = (start?: TerminalPaneStart): void =>
      useAppStore.setState({
        terminalPaneStartsByPaneKey: start ? { [session.cacheKey]: start } : {}
      })
    const refuse = (): void => publish({ status: 'failed', reason: UNREADABLE })
    let onStart = refuse
    Object.assign(window.api, {
      runtime: {
        call: async () => {
          onStart()
          return { ok: true, result: { ok: true, frameSeq: 0, result: {} } }
        }
      }
    })
    const stream = session.captureTransportOutputCallbacks(() => {}, null).callbacks
    refuse()
    defersToMainPaneStart(session, way === 'a reconnect' ? () => {} : started)
    for (let click = 0; click < 2; click++) {
      expect(await session.transport.retryPaneOwner?.()).toBe('held')
      expect(offersPaneOwnerRetry(session.transport)).toBe(true)
    }

    if (way === 'its retry') {
      onStart = () => publish()
      expect(await session.transport.retryPaneOwner?.()).toBe(true)
    } else {
      publish()
      if (way === 'a reconnect') {
        stream.onConnect()
      }
    }
    expect(shown()).toBeNull()

    // As the error card's Retry asks: the pane's own retry first, else the transport's recovery.
    await (session.transport.retryPaneOwner?.() ?? session.transport.retryRecovery?.(true))
    expect.soft(recovered).toEqual([true])

    refuse()
    reattachRoutedPaneAfterStart(session, 'pty-old')
    expect(shown()?.refusal).toBe('unreadable')
    expect.soft(offersPaneOwnerRetry(session.transport)).toBe(false)
  }
)

it('starts and attaches a paired pane again when its account refuses only the attach', async () => {
  showTab('tab-paired', 'pty-old')
  const { session, started, shown } = paneWithErrors('tab-paired')
  session.runtimeEnvironmentId = 'env-1'
  session.transport.getRuntimeEnvironmentId = () => 'env-1'
  let starts = 0
  Object.assign(window.api, {
    runtime: {
      call: async () => {
        starts += 1
        useAppStore.setState({ terminalPaneStartsByPaneKey: {} })
        return { ok: true, result: { ok: true, frameSeq: 0, result: {} } }
      }
    }
  })
  let activations = 0
  const activationFails = (): void => {
    activations += 1
    session
      .captureTransportOutputCallbacks(
        (error) => session.deps.onPtyErrorRef?.current?.(1, error),
        null
      )
      .callbacks.onError(UNREADABLE)
  }
  session.transport.reopenAfterHostReturned = () => {
    if (starts === 3) {
      activations += 1
      started()
    } else {
      activationFails()
    }
    return true
  }
  useAppStore.setState({
    terminalPaneStartsByPaneKey: { [session.cacheKey]: { status: 'failed', reason: UNREADABLE } }
  })
  defersToMainPaneStart(session, activationFails)

  for (let click = 1; click <= 2; click++) {
    await session.transport.retryPaneOwner?.()
    // The first click's frame and refusal come before its reply; the second has no wait left to attach.
    expect([starts, activations]).toEqual([click, click])
    expect(shown()?.refusal).toBe('unreadable')
    expect(offersPaneOwnerRetry(session.transport)).toBe(true)
  }
  await session.transport.retryPaneOwner?.()
  expect([starts, activations]).toEqual([3, 3])
  expect(shown()).toBeNull()
  expect(session.transport.retryPaneOwner).toBeUndefined()
})

it('leaves an owner error met while attaching to the paired transport', async () => {
  showTab('tab-paired', 'pty-old')
  const { session } = paneWithErrors('tab-paired')
  session.runtimeEnvironmentId = 'env-1'
  useAppStore.setState({
    terminalPaneStartsByPaneKey: { [session.cacheKey]: { status: 'failed', reason: UNREADABLE } }
  })
  defersToMainPaneStart(session, () =>
    session
      .captureTransportOutputCallbacks(() => {}, null)
      .callbacks.onError('terminal_pane_owner_changed')
  )
  expect(session.transport.retryPaneOwner).toBeDefined()
  useAppStore.setState({ terminalPaneStartsByPaneKey: {} })
  expect(session.transport.retryPaneOwner).toBeUndefined()
})

const freshSpawnStubs = {
  clearPaneMode2031State: () => {},
  clearHiddenOutputRestoreState: () => {},
  resetFreshSpawnFollowOutput: () => {},
  groundInputModesForNewProcess: () => {},
  prepareFreshShellViewportForSpawn: () => {},
  shouldDeclareHiddenAtSpawn: () => false,
  createProcessExitState: () => ({}),
  noteBoundProcessIncarnation: () => {},
  clearRegisteredStartupLaunchConfig: () => {},
  reattachDeferral: { finish: () => {} },
  settlePaneAttachAttempt: () => {}
}

it('drops the account refusal once a retry started a process that already exited', async () => {
  showTab('tab-exited', 'pty-old')
  const { session, shown } = paneWithErrors('tab-exited')
  const exited = { id: 'pty-new', exitedBeforeAttach: true }
  Object.assign(session, {
    ...freshSpawnStubs,
    pendingSpawnKey: session.cacheKey,
    registerEffectiveLaunchConfig: () => {},
    keepResumeRecordAfterColdRestoreSpawn: () => {},
    reconcilePtySizeAfterSpawn: () => {},
    registerPaneSerializerFor: () => {}
  })
  Object.assign(window.api, { pty: { declarePendingPaneSerializer: async () => null } })
  session.pane.terminal.onRender = () => ({ dispose: () => {} })
  session.transport.connect = async () => exited
  bindHandleReattachResult(session)
  bindStartFreshSpawn(session)

  for (const end of [
    () => session.handleReattachResult(exited),
    () => session.startFreshSpawn(),
    () => showPaneTerminalEnded(session)
  ]) {
    session.deps.onPtyErrorRef?.current?.(1, 'an unrelated error')
    session.deps.onPtyErrorRef?.current?.(1, UNREADABLE)
    expect(shown()?.refusal).toBe('unreadable')
    await end()
    expect.soft(shown()).toEqual({ refusal: null, error: 'an unrelated error' })
  }
})

it.each([
  ["Couldn't read the Devin account", true],
  ["Devin account removed\nThis terminal's conversation was deleted with it.", true],
  ['shell unavailable', false]
] as const)(
  'retains a swept conversation only for an account refusal (%s)',
  async (message, retained) => {
    const retired: string[] = []
    Object.assign(window.api, {
      worktrees: {
        retireStrandedSleepRecords: async ({ paneKeys }: { paneKeys: string[] }) => {
          retired.push(...paneKeys)
        }
      },
      runtime: { call: async () => ({ ok: true, result: { ok: true, frameSeq: 0, result: {} } }) }
    })
    const paneKey = makePaneKey('tab-gone', LEAF_ID)
    const account = 'aaaaaaaa-0000-4000-8000-000000000001'
    useAppStore.setState({
      tabsByWorktree: { [WT]: [] },
      sleepingAgentSessionsByPaneKey: {
        [paneKey]: {
          paneKey,
          tabId: 'tab-gone',
          worktreeId: WT,
          agent: 'devin',
          providerSession: { key: 'session_id', id: 'sess-1' },
          prompt: 'p',
          state: 'working',
          origin: 'quit',
          capturedAt: Date.now(),
          updatedAt: Date.now(),
          launchConfig: { agentArgs: '', agentEnv: { ORCA_DATA_ACCOUNT_ID: account } }
        }
      }
    })
    expect(resumeSleepingAgentSessionsForWorktree(WT, { suppressNavigation: true })).toBe(1)
    const state = useAppStore.getState()
    const tab = state.tabsByWorktree[WT]![0]!
    const session = connectPane(tab.id)
    Object.assign(window.api, { pty: { declarePendingPaneSerializer: async () => null } })
    Object.assign(session, {
      paneStartup: state.pendingStartupByTabId[tab.id],
      pendingSpawnKey: session.cacheKey,
      tabGeneration: tab.generation ?? 0,
      transportStreamGeneration: 0,
      ...freshSpawnStubs
    })
    session.deps.paneTransportsRef = { current: new Map([[session.pane.id, session.transport]]) }
    session.pane.terminal.onRender = () => ({ dispose: () => {} })
    session.transport.ownsRecovery = () => true
    session.transport.connect = async ({ callbacks }) => {
      callbacks.onError?.(message)
    }
    bindCaptureTransportOutputCallbacks(session)
    installSpawnDeferredSleep(session)
    bindStartFreshSpawn(session)
    await session.startFreshSpawn()
    expect(session.transportStreamGeneration).toBe(1)
    const kept = useAppStore.getState().sleepingAgentSessionsByPaneKey[session.cacheKey]
    if (retained) {
      expect(kept).toMatchObject({
        paneKey: session.cacheKey,
        tabId: tab.id,
        providerSession: { key: 'session_id', id: 'sess-1' },
        launchConfig: { agentEnv: { ORCA_DATA_ACCOUNT_ID: account } }
      })
      state.consumeTabStartupCommand(tab.id)
      state.rememberSleepingAgentSession({ ...kept!, paneKey, tabId: 'tab-gone' })
      for (let sweep = 0; sweep < 2; sweep++) {
        expect(resumeSleepingAgentSessionsForWorktree(WT, { suppressNavigation: true })).toBe(0)
      }
      await Promise.resolve()
      expect(retired).toContain(paneKey)
      expect(retired).not.toContain(session.cacheKey)
      expect(useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]).toBeUndefined()
      expect(useAppStore.getState().sleepingAgentSessionsByPaneKey[session.cacheKey]).toEqual(kept)
      expect(useAppStore.getState().tabsByWorktree[WT]).toHaveLength(1)
    } else {
      expect(kept).toBeUndefined()
    }
  }
)
