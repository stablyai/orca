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

/** Opens conversations from history whose account refuses them, and presses Try again. */
async function serverRefusingHistory() {
  const { runtime, sessions, spawn, nextSpawns } = await headlessServerWithOnePane()
  const { catalog, layout, launches, records } = runtime.parts
  const resolveScope = vi.spyOn(catalog, 'resolveTerminalWorkspaceLaunchScope')
  const agentEnv = { ORCA_DATA_ACCOUNT_ID: 'aaaaaaaa-0000-4000-8000-000000000001' }
  const resumeProviderSession = { key: 'session_id' as const, id: 'ses_history' }
  const leafOf = (tabId: string) => `33333333-3333-4333-8333-33333333333${tabId.at(-1)}`
  const open = (tabId: string, refusal: 'removed' | 'unreadable' | Error) => {
    nextSpawns.push({
      error: refusal instanceof Error ? refusal : new DataAccountError('opencode', refusal)
    })
    return launches
      .createTerminal(`id:${WORKTREE_ID}`, {
        tabId,
        leafId: leafOf(tabId),
        keepPaneOnStartFailure: true,
        command: 'opencode --session ses_history',
        env: agentEnv,
        launchAgent: 'opencode',
        launchConfig: { agentArgs: '', agentEnv },
        resumeProviderSession
      })
      .catch((error: DataAccountError) => error.reason)
  }
  const tryAgain = async (tabId: string, workspace = WORKTREE_ID) => {
    const leafId = leafOf(tabId)
    const before = spawn.mock.calls.length
    const paneKey = `${tabId}:${leafId}`
    await layout.applyLayoutCommand({ type: 'startPane', workspace, tabId, paneKey })
    await vi.waitFor(() => expect(spawn.mock.calls.length).toBeGreaterThan(before))
    await runtime.parts.restoredPanes
      .paneStarter()
      .settled({ worktreeId: workspace, tabId, leafId })
    return spawn.mock.calls.slice(before).map(([start]) => start)
  }
  const asAsked = expect.objectContaining({
    resumeProviderSession,
    env: expect.objectContaining(agentEnv)
  })
  const moveTab = (tabId: string, toWorkspace: string) =>
    layout.applyLayoutCommand({
      type: 'moveTabToWorkspace',
      workspace: WORKTREE_ID,
      toWorkspace,
      tabs: [{ tabId, newTabId: tabId, newEntityId: tabId }]
    })
  const statusOf = (tabId: string) =>
    records.paneStarts.startStatuses.peek(`${tabId}:${leafOf(tabId)}`)
  return {
    runtime,
    sessions,
    layout,
    records,
    resolveScope,
    spawn,
    nextSpawns,
    leafOf,
    open,
    tryAgain,
    asAsked,
    moveTab,
    statusOf
  }
}

it('starts a refused conversation from history again as it was asked, until its pane closes', async () => {
  const server = await serverRefusingHistory()
  const { layout, records, resolveScope, spawn, nextSpawns } = server
  const { leafOf, open, tryAgain, asAsked, moveTab, statusOf } = server

  // The same conversation, refused in two tabs: neither may end in a plain shell.
  expect(await open('tab-1', 'unreadable')).toBe('unreadable')
  expect(await open('tab-2', 'unreadable')).toBe('unreadable')
  nextSpawns.push({ error: new DataAccountError('opencode', 'unreadable') })
  expect(await tryAgain('tab-1')).toEqual([asAsked])
  expect(await tryAgain('tab-1')).toEqual([asAsked])
  expect(await tryAgain('tab-2')).toEqual([asAsked])

  // Moved to another workspace, it starts there.
  const toWorkspace = 'repo-1::/workspace-2'
  await open('tab-3', 'unreadable')
  expect(await moveTab('tab-3', toWorkspace)).toMatchObject({ ok: true })
  expect(await tryAgain('tab-3', toWorkspace)).toEqual([asAsked])
  expect(resolveScope.mock.lastCall?.[0]).toBe(`id:${toWorkspace}`)

  // Another failure ends the request, and a removed account never leaves one.
  await open('tab-4', 'unreadable')
  nextSpawns.push({ error: new Error('spawn EACCES') })
  await tryAgain('tab-4')
  await open('tab-5', 'removed')
  await open('tab-7', new Error("Couldn't read the OpenCode account"))
  expect(['tab-4', 'tab-5', 'tab-7'].map((tabId) => statusOf(tabId)?.again)).toEqual([
    undefined,
    undefined,
    undefined
  ])

  await open('tab-6', 'unreadable')
  await layout.applyLayoutCommand({
    type: 'closeTabs',
    workspace: WORKTREE_ID,
    tabIds: ['tab-6']
  })
  expect(statusOf('tab-6')).toBeNull()
  const starts = spawn.mock.calls.length
  const paneKey = `tab-6:${leafOf('tab-6')}`
  expect(
    await layout.applyLayoutCommand({
      type: 'startPane',
      workspace: WORKTREE_ID,
      tabId: 'tab-6',
      paneKey
    })
  ).toMatchObject({ ok: false, code: 'pane_not_found' })
  expect(spawn).toHaveBeenCalledTimes(starts)

  // Closing one side of a split ends that side alone.
  await open('tab-8', 'unreadable')
  const sibling = leafOf('tab-9')
  expect(
    await layout.applyLayoutCommand({
      type: 'splitPane',
      workspace: WORKTREE_ID,
      tabId: 'tab-8',
      leafId: leafOf('tab-8'),
      direction: 'vertical',
      newLeafId: sibling
    })
  ).toMatchObject({ ok: true })
  records.paneStarts.startStatuses.set(`tab-8:${sibling}`, { status: 'failed', reason: 'kept' })
  await layout.applyLayoutCommand({
    type: 'closePane',
    workspace: WORKTREE_ID,
    tabId: 'tab-8',
    leafId: leafOf('tab-8')
  })
  expect(statusOf('tab-8')).toBeNull()
  expect(records.paneStarts.startStatuses.peek(`tab-8:${sibling}`)?.reason).toBe('kept')
})

describe('removing the workspace of a refused start', () => {
  async function serverRemovingWorkspaces() {
    const server = await serverRefusingHistory()
    const { runtime, sessions } = server
    // The fake store deletes a workspace's saved layout as the real one does.
    Object.assign(sessions, {
      getProfileStorageDirectory: () => undefined,
      removeWorktreeMeta: (target: Parameters<Store['removeWorktreeMeta']>[0]) => {
        const workspaceSession = sessions.getWorkspaceSession()
        const saved = new Store({ serializedState: JSON.stringify({ workspaceSession }) })
        saved.removeWorktreeMeta(target)
        sessions.parts.sessionSnapshots.setWorkspaceSession(saved.getWorkspaceSession())
      }
    })
    const removeWorkspace = () =>
      runtime.parts.workspaceRemoval.removeWorktreeMetadataAndHistory(
        runtime.parts.host.requireStore(),
        WORKTREE_ID,
        'local'
      )
    return { ...server, removeWorkspace }
  }

  it('forgets the start though no tab list ever named its pane', async () => {
    const { open, statusOf, removeWorkspace } = await serverRemovingWorkspaces()
    await open('tab-1', 'unreadable')
    expect(statusOf('tab-1')?.again).toBeDefined()
    await removeWorkspace()
    expect(statusOf('tab-1')).toBeNull()
  })

  it('keeps the start of a tab moved away while the tab list still names it there', async () => {
    const server = await serverRemovingWorkspaces()
    const { runtime, open, tryAgain, asAsked, moveTab, removeWorkspace } = server
    await open('tab-1', 'unreadable')
    const { tabs } = runtime.parts
    tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(WORKTREE_ID, { force: true })
    const toWorkspace = 'repo-1::/workspace-2'
    expect(await moveTab('tab-1', toWorkspace)).toMatchObject({ ok: true })
    const listed = tabs.mobileSessionTabsByWorktree.get(WORKTREE_ID)?.tabs ?? []
    expect(listed.some((tab) => 'parentTabId' in tab && tab.parentTabId === 'tab-1')).toBe(true)
    await removeWorkspace()
    expect(await tryAgain('tab-1', toWorkspace)).toEqual([asAsked])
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
