import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { WorkspaceSleepNotice } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import { DataAccountError } from '#shared/agent-launch/environment/managed-data-account-resume'
import { paneAgentIdentity } from '../../../agent-hooks/server/panes/pane-agent-identity'
import { Store } from '../../../persistence/loading-store/store'
import { initTelemetry, shutdownTelemetry } from '../../../telemetry/client'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../../terminal/layout/orca-runtime-layout-owner-start-fixture'
import { committingSpawn } from '../../terminal/layout/bind-first-pane.test-fixture'

type CapturedTelemetry = { event: string; properties: Record<string, unknown> }
const { capturedTelemetry } = vi.hoisted(() => {
  Object.assign(globalThis, {
    ORCA_BUILD_IDENTITY: 'stable',
    ORCA_POSTHOG_WRITE_KEY: 'phc_test_key'
  })
  const list: CapturedTelemetry[] = []
  return { capturedTelemetry: list }
})

vi.mock('posthog-node', () => ({
  PostHog: class {
    optedOut = false
    capture(msg: CapturedTelemetry) {
      capturedTelemetry.push(msg)
    }
    optIn = () => Promise.resolve()
    optOut = () => Promise.resolve()
    on = () => () => {}
    flush = () => Promise.resolve()
    shutdown = () => Promise.resolve()
  }
}))

/** A headless server with one live shell pane; its provider's stops wait on `releaseStops`. */
async function headlessServerWithOnePane() {
  const { runtime, store } = setupLayoutOwnerRuntime()
  const sessions = store
  const live = new Set<string>()
  const resolved = { id: WORKTREE_ID, repoId: 'repo-1', path: '/workspace', connectionId: null }
  Object.assign(store, { getAllWorktreeMeta: () => ({}), getWorktreeMeta: () => undefined })
  Object.assign(runtime.parts.catalog, {
    resolveWorkspaceSelector: async () => resolved,
    getResolvedWorktreeMap: async () => new Map([[WORKTREE_ID, resolved]])
  })
  // The provider inventory: every terminal spawned and not yet stopped is live.
  runtime.parts.registry.refreshPtyWorktreeRecordsFromController = async () => new Set(live)
  let minted = 0
  type SpawnArgs = {
    tabId?: string
    leafId?: string
    resumeProviderSession?: AgentProviderSessionMetadata
  }
  const nextSpawns: {
    error?: Error
    isReattach?: true
    stripResume?: true
  }[] = []
  // As spawn-commit-binding.ts does: a new terminal's pane binding is saved with it.
  const spawn = vi.fn(async ({ tabId, leafId, resumeProviderSession }: SpawnArgs) => {
    const next = nextSpawns.shift()
    if (next?.error) {
      throw next.error
    }
    const id = `pty-${++minted}`
    live.add(id)
    const session = sessions.getWorkspaceSession()
    const layout = tabId ? session.terminalLayoutsByTabId[tabId] : undefined
    if (tabId && leafId && layout) {
      sessions.parts.sessionSnapshots.setWorkspaceSession({
        ...session,
        terminalLayoutsByTabId: {
          ...session.terminalLayoutsByTabId,
          [tabId]: { ...layout, ptyIdsByLeafId: { ...layout.ptyIdsByLeafId, [leafId]: id } }
        }
      })
    }
    return {
      id,
      ...(next?.isReattach ? { isReattach: true as const } : {}),
      ...(!next?.isReattach && !next?.stripResume && resumeProviderSession
        ? { resumeProviderSession }
        : {})
    }
  })
  const stops: { held: boolean; release: () => void; requested: number } = {
    held: false,
    release: () => {},
    requested: 0
  }
  runtime.parts.ptyHost.setPtyController({
    spawn: committingSpawn(runtime, spawn),
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    stopAndWait: async (ptyId: string) => {
      stops.requested += 1
      if (stops.held) {
        await new Promise<void>((resolve) => (stops.release = resolve))
      }
      live.delete(ptyId)
      await runtime.parts.exits.onPtyExit(ptyId, 0)
      return true
    }
  })
  const terminal = await runtime.parts.launches.createTerminal(`id:${WORKTREE_ID}`, {})
  const { paneKey, tabId } = terminal
  if (!paneKey || !tabId) {
    throw new Error('the created terminal names no pane')
  }
  const created = { paneKey, tabId }
  const leafId = paneKey.slice(tabId.length + 1)
  const activate = (intent?: 'user' | 'automatic') =>
    runtime.parts.tabEdits.activateMobileSessionTab(
      `id:${WORKTREE_ID}`,
      created.tabId,
      leafId,
      intent ? { intent, person: 'owner' } : { person: 'owner' }
    )
  const paneState = async () => {
    const tab = (await runtime.parts.tabs.listMobileSessionTabs(`id:${WORKTREE_ID}`)).tabs[0]
    return tab?.type === 'terminal' ? { status: tab.status, ptyId: tab.ptyId } : null
  }
  return { runtime, sessions, spawn, nextSpawns, stops, created, activate, paneState }
}

describe('opening a pane while its server is putting it to sleep', () => {
  // Old clients send no intent; the host treats that as the user's open.
  it.each(['user', undefined] as const)(
    'with intent %s waits the sleep out, then wakes the pane into a new terminal',
    async (intent) => {
      const server = await headlessServerWithOnePane()
      server.stops.held = true
      const sleep = server.runtime.parts.stops.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`)
      await vi.waitFor(() => expect(server.stops.requested).toBe(1))
      let opened = false
      const open = server.activate(intent).then(() => (opened = true))
      for (let turn = 0; turn < 20; turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      expect(opened).toBe(false)
      server.stops.release()
      await sleep
      await open
      expect(server.spawn).toHaveBeenCalledTimes(2)
      expect(await server.paneState()).toEqual({ status: 'ready', ptyId: 'pty-2' })
    }
  )

  it('does not restart a live pane that still carries a sleep record', async () => {
    const server = await headlessServerWithOnePane()
    const { paneKey, tabId } = server.created
    const record: SleepingAgentSessionRecord = {
      paneKey,
      tabId,
      worktreeId: WORKTREE_ID,
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'conversation' },
      prompt: 'resume',
      state: 'done',
      origin: 'worktree-sleep',
      capturedAt: 1,
      updatedAt: 1
    }
    const session = server.sessions.getWorkspaceSession()
    server.sessions.parts.sessionSnapshots.setWorkspaceSession({
      ...session,
      sleepingAgentSessionsByPaneKey: { [paneKey]: record }
    })
    await server.activate('user')
    await server.activate()
    expect(server.spawn).toHaveBeenCalledTimes(1)
    expect(await server.paneState()).toEqual({ status: 'ready', ptyId: 'pty-1' })
  })
})

describe('a start its account refuses', () => {
  const agentEnv = { ORCA_DATA_ACCOUNT_ID: 'aaaaaaaa-0000-4000-8000-000000000001' }
  const providerSession = { key: 'session_id' as const, id: 'ses_refused' }
  const asAsked = expect.objectContaining({
    resumeProviderSession: providerSession,
    env: expect.objectContaining(agentEnv)
  })

  it('never turns a refused conversation from history into a shell, and opens it again once readable', async () => {
    const { runtime, spawn, nextSpawns } = await headlessServerWithOnePane()
    const { layout, launches, records, tabEdits, tabs } = runtime.parts
    const leafId = '33333333-3333-4333-8333-333333333331'
    const open = (tabId: string) =>
      launches.createTerminal(`id:${WORKTREE_ID}`, {
        tabId,
        leafId,
        keepPaneOnStartFailure: true,
        command: 'opencode --session ses_refused',
        env: agentEnv,
        launchAgent: 'opencode',
        launchConfig: { agentArgs: '', agentEnv },
        resumeProviderSession: providerSession
      })
    const startPane = () =>
      layout.applyLayoutCommand({
        type: 'startPane',
        workspace: WORKTREE_ID,
        tabId: 'history-1',
        paneKey: `history-1:${leafId}`
      })
    nextSpawns.push({ error: new DataAccountError('opencode', 'unreadable') })
    await expect(open('history-1')).rejects.toMatchObject({ reason: 'unreadable' })
    const starts = spawn.mock.calls.length
    expect(records.paneStarts.startStatuses.peek(`history-1:${leafId}`)).toEqual({
      status: 'failed',
      reason: "Couldn't read the OpenCode account",
      final: true
    })

    tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(WORKTREE_ID, { force: true })
    // Neither a phone opening the tab nor a window asking for the pane starts anything.
    await expect(
      tabEdits.activateMobileSessionTab(`id:${WORKTREE_ID}`, 'history-1', leafId, {
        person: 'owner',
        intent: 'user'
      })
    ).rejects.toMatchObject({ reason: 'unreadable', data: { final: true } })
    await startPane()
    await layout.applyLayoutCommand({
      type: 'closeTabs',
      workspace: WORKTREE_ID,
      tabIds: ['history-1']
    })
    expect(await startPane()).toMatchObject({ ok: false, code: 'pane_not_found' })
    expect(spawn).toHaveBeenCalledTimes(starts)

    await open('history-2')
    expect(spawn.mock.calls.slice(starts)).toEqual([[asAsked]])
  })

  it('starts a refused sleeping conversation again on its own account', async () => {
    const { runtime, sessions, spawn, nextSpawns, created, activate } =
      await headlessServerWithOnePane()
    await runtime.parts.stops.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`)
    const { paneKey, tabId } = created
    sessions.parts.sessionSnapshots.setWorkspaceSession({
      ...sessions.getWorkspaceSession(),
      sleepingAgentSessionsByPaneKey: {
        [paneKey]: {
          paneKey,
          tabId,
          worktreeId: WORKTREE_ID,
          agent: 'opencode',
          providerSession,
          launchConfig: { agentArgs: '', agentEnv },
          prompt: '',
          state: 'done',
          origin: 'worktree-sleep',
          capturedAt: 1,
          updatedAt: 1
        }
      }
    })
    const starts = spawn.mock.calls.length
    nextSpawns.push({ error: new DataAccountError('opencode', 'unreadable') })
    const refused: DataAccountError = await activate('user').then(
      () => expect.unreachable(),
      (error) => error
    )
    expect(refused).toMatchObject({ reason: 'unreadable' })
    expect(refused.data).toBeUndefined()
    expect(runtime.startStatusOf(paneKey)?.final).toBeUndefined()

    await activate('user')
    expect(spawn.mock.calls.slice(starts)).toEqual([[asAsked], [asAsked]])
  })
})

describe('releasing a chat worker by sleeping its workspace', () => {
  it('leaves a terminal opened after the release checked the workspace running and awake', async () => {
    const { runtime, stops, paneState } = await headlessServerWithOnePane()
    const suspendVm = vi.fn(async () => {})
    const ended: unknown[] = []
    Object.assign(runtime.parts.workspaces, {
      workspaceSleepPlatform: { ownsVm: () => true, suspendVm },
      notifyWorkspaceSleep: (notice: WorkspaceSleepNotice) =>
        notice.phase === 'ended' && ended.push(notice.slept)
    })

    const [outcome] = await runtime.parts.workspaces.sleepWorkspaces({
      targets: [{ worktreeId: WORKTREE_ID, terminalHost: { kind: 'self' }, chatHosts: [] }],
      workerRelease: { stopped: false }
    })

    expect(outcome.failure).toBeDefined()
    expect(stops.requested).toBe(0)
    expect(await paneState()).toEqual({ status: 'ready', ptyId: 'pty-1' })
    expect(ended).toEqual([false])
    expect(suspendVm).not.toHaveBeenCalled()
  })
})

describe('terminal_agent_wake_outcome telemetry', () => {
  const wakeEvents = () =>
    capturedTelemetry.filter((entry) => entry.event === 'terminal_agent_wake_outcome')

  beforeEach(() => {
    for (const envVar of 'DO_NOT_TRACK ORCA_TELEMETRY_DISABLED CI GITHUB_ACTIONS GITLAB_CI CIRCLECI TRAVIS BUILDKITE JENKINS_URL TEAMCITY_VERSION'.split(
      ' '
    )) {
      vi.stubEnv(envVar, undefined)
    }
    capturedTelemetry.length = 0
    vi.spyOn(Math, 'random').mockReturnValue(0.05)
    const store = new Store({
      serializedState: JSON.stringify({
        settings: {
          telemetry: {
            installId: 'install-wake-telemetry-test',
            optedIn: true,
            existedBeforeTelemetryRelease: false,
            sharingWasOff: false
          }
        }
      })
    })
    let start: (() => void) | undefined
    initTelemetry(store, (fn) => {
      start = fn
      return () => {}
    })
    start?.()
  })

  afterEach(async () => {
    await shutdownTelemetry()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  async function sleptPaneWithRecord(
    fields?: Pick<SleepingAgentSessionRecord, 'agent' | 'providerSession' | 'prompt'>
  ) {
    const server = await headlessServerWithOnePane()
    await server.runtime.parts.stops.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`)
    if (fields) {
      const { paneKey, tabId } = server.created
      const session = server.sessions.getWorkspaceSession()
      server.sessions.parts.sessionSnapshots.setWorkspaceSession({
        ...session,
        sleepingAgentSessionsByPaneKey: {
          [paneKey]: {
            paneKey,
            tabId,
            worktreeId: WORKTREE_ID,
            state: 'done',
            origin: 'worktree-sleep',
            capturedAt: 1,
            updatedAt: 1,
            ...fields
          }
        }
      })
    }
    return server
  }

  it('counts a normal wake of a saved sleeping agent as resumed and ignores panes without a sleep record', async () => {
    const plain = await sleptPaneWithRecord()
    await plain.activate('user')
    expect(await plain.paneState()).toEqual({ status: 'ready', ptyId: 'pty-2' })

    const server = await sleptPaneWithRecord({
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'conv-wake-1' },
      prompt: 'secret prompt'
    })
    await server.activate('user')

    expect(wakeEvents()).toHaveLength(1)
    expect(wakeEvents()[0]?.properties).toMatchObject({
      result: 'resumed',
      agent_kind: 'claude-code',
      sample_rate: 0.1
    })
    expect(wakeEvents()[0]?.properties).not.toHaveProperty('prompt')
    expect(wakeEvents()[0]?.properties).not.toHaveProperty('paneKey')
  })

  it('counts a slept agent refused as ended by the person as shell_agent_ended', async () => {
    const server = await sleptPaneWithRecord({
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'conv-ended-1' },
      prompt: 'resume'
    })
    Object.assign(server.runtime.parts.agents, {
      readPaneAgentIdentity: (key: string, saved?: SleepingAgentSessionRecord | null) =>
        paneAgentIdentity({
          paneKey: key,
          savedRecord: saved ?? undefined,
          worktreeId: WORKTREE_ID,
          ended: true
        })
    })

    await server.activate('user')

    expect(wakeEvents()).toHaveLength(1)
    expect(wakeEvents()[0]?.properties).toMatchObject({
      result: 'shell_agent_ended',
      agent_kind: 'codex',
      sample_rate: 0.1
    })
  })

  it('counts nothing for a failed start or takeover, and counts a stripped resume as shell_other', async () => {
    const failedThenStripped = await sleptPaneWithRecord({
      agent: 'codex',
      providerSession: { key: 'session_id', id: 'conv-retry-1' },
      prompt: 'resume'
    })
    failedThenStripped.nextSpawns.push(
      { error: new Error('host_disconnected') },
      { stripResume: true }
    )
    await expect(failedThenStripped.activate('user')).rejects.toThrow('host_disconnected')
    await failedThenStripped.activate('user')

    const takenOver = await sleptPaneWithRecord({
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'conv-adopt-1' },
      prompt: 'resume'
    })
    takenOver.nextSpawns.push({ isReattach: true })
    await takenOver.activate('user')
    expect(await takenOver.paneState()).toEqual({ status: 'ready', ptyId: 'pty-2' })

    expect(wakeEvents()).toHaveLength(1)
    expect(wakeEvents()[0]?.properties).toMatchObject({
      result: 'shell_other',
      agent_kind: 'codex',
      sample_rate: 0.1
    })
  })
})
