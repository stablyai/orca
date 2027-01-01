import { spawnInAdmittedPane } from '../launch/runtime-pane-admission'
import { loadWorkspaceLayout } from '#shared/workspace-layout/persistence/workspace-layout-load'
import { saveWorkspaceLayout } from '#shared/workspace-layout/persistence/workspace-layout-save'
import {
  terminalTabSchema,
  workspaceSessionStateSchema
} from '#shared/workspace-session/workspace-session-schema'
import { resolveAgentStartupPlanInputs } from '#shared/agent-launch/startup/agent-startup-plan-inputs'
import { buildAgentStartupPlan } from '#shared/agent-launch/startup/tui-agent-startup'
import { sleepingAgentSessionRecordSchema } from '#shared/workspace-session/workspace-session-sleeping-agents'
import { expect, it, vi } from 'vitest'
import { publishAgentLaunchTabEarly } from '../../rpc/methods/agent-launch/agent-launch-tab-publication'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { getDaemonSessionResultMetadata } from '../../../daemon/protocol/daemon-create-or-attach-result'
import { SessionLaunchNote } from '../../../daemon/sessions/session-launch-note'
import type { PtyRuntimeControllerDeps } from '../../../ipc/pty/runtime/controller-deps'
import { attachPtyFromRuntimeController } from '../../../ipc/pty/runtime/operations'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'
import { bindPaneFirst, registerBoundPty, storeOf } from '../layout/bind-first-pane.test-fixture'
import {
  hookStatusResumeCommand,
  quitResumeRecords,
  resumeStatusFromHookRow,
  type PaneLaunchConfigOf
} from './hook-status-resume-records'

const leafId = '22222222-2222-4222-8222-222222222222'
const paneKey = `tab-a:${leafId}`
const fullAccess = { agentArgs: '--dangerously-skip-permissions', agentEnv: {} }
const session = {
  ...getDefaultWorkspaceSession(),
  tabsByWorktree: {
    'wt-a': [
      {
        id: 'tab-a',
        ptyId: null,
        worktreeId: 'wt-a',
        title: 'Claude',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 0
      }
    ]
  },
  sleepingAgentSessionsByPaneKey: {
    [paneKey]: {
      paneKey,
      tabId: 'tab-a',
      worktreeId: 'wt-a',
      agent: 'claude' as const,
      providerSession: { key: 'session_id' as const, id: 'session-a' },
      prompt: '',
      state: 'done' as const,
      capturedAt: 1,
      updatedAt: 1,
      origin: 'live' as const,
      launchConfig: fullAccess
    }
  }
}

function commandFor(
  row: Partial<AgentStatusIpcPayload>,
  launchConfigOf: PaneLaunchConfigOf = () => undefined
) {
  const status = resumeStatusFromHookRow(
    {
      paneKey,
      agentType: 'claude',
      state: 'done',
      prompt: '',
      connectionId: null,
      receivedAt: 2,
      stateStartedAt: 2,
      ...row
    },
    undefined
  )
  return hookStatusResumeCommand({
    status: status!,
    session,
    worktreeId: 'wt-a',
    launchConfigOf
  })
}

/** The options a status of the saved session keeps while the reattached launch is being checked. */
function reattachedDuringCheck(handoverPgid?: number) {
  const { runtime } = setupLayoutOwnerRuntime()
  const retired = new Promise<unknown>((resolve) => {
    runtime.parts.ptyHost.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      setLaunchNote: (_ptyId, change) => resolve(change),
      supportsForegroundObservation: () => true,
      inspectProcess: async (ptyId) => ({
        foregroundProcess: 'claude',
        hasChildProcesses: true,
        foregroundObservation: {
          ptyId,
          ptyIncarnationId: 'incarnation-a',
          authorityGeneration: 'test',
          observationEpoch: 1,
          capturedAgeMs: 0,
          verdict: 'observed',
          source: 'pty-master',
          foregroundKind: 'non-shell',
          processName: 'claude',
          foregroundPgid: 33
        }
      })
    })
  })
  const incarnationId = 'incarnation-a'
  registerBoundPty(runtime, 'pty-a', WORKTREE_ID, null, {
    tabId: 'tab-a',
    leafId,
    incarnationId,
    providerReattachLaunchIdentity: { incarnationId, launchAgent: 'claude' },
    reattach: { launchNote: { launchToken: 'token', launchConfig: fullAccess, handoverPgid } }
  })
  const command = commandFor(
    { state: 'working', providerSession: { key: 'session_id', id: 'session-a' } },
    runtime.parts.launches.getLaunchStatementForPaneKey
  )
  return { command, retired }
}

/** The saved options after a restarted Orca attaches by itself, as a server does: no pane opens. */
async function afterMainAttach(
  front: { shell?: true; pgid: number; processName?: string; unverifiable?: true },
  source:
    | 'restart'
    | 'recognized'
    | 'before-input'
    | 'unobserved'
    | 'handover'
    | 'recognized-handover' = 'restart',
  launchAgent: TuiAgent = 'claude',
  paneFirst = false
) {
  const { runtime } = setupLayoutOwnerRuntime()
  const incarnationId = 'incarnation-a'
  const noteChanges: unknown[] = []
  const processName = front.processName ?? (front.shell ? 'bash' : 'claude')
  const inspectProcess = vi.fn(async (ptyId: string) => ({
    foregroundProcess: processName,
    hasChildProcesses: !front.shell,
    foregroundObservation: {
      ptyId,
      ptyIncarnationId: incarnationId,
      authorityGeneration: 'test',
      observationEpoch: 1,
      capturedAgeMs: 0,
      ...(front.unverifiable
        ? { verdict: 'unverifiable' as const, reason: 'foreground_process_unreadable' as const }
        : {
            verdict: 'observed' as const,
            source: 'pty-master' as const,
            foregroundKind: front.shell ? ('shell' as const) : ('non-shell' as const),
            processName,
            foregroundPgid: front.pgid
          })
    }
  }))
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    setLaunchNote: (_ptyId, change) => noteChanges.push(change),
    supportsForegroundObservation: () => true,
    inspectProcess
  })
  bindPaneFirst(runtime, {
    worktreeId: WORKTREE_ID,
    tabId: 'tab-a',
    leafId,
    ptyId: 'pty-a',
    incarnationId
  })
  runtime.parts.registry.recordPtyWorktree('pty-a', WORKTREE_ID, {
    connected: true,
    incarnationId,
    tabId: 'tab-a',
    paneKey
  })
  const launchNote = new SessionLaunchNote()
  launchNote.change({ arm: { launchToken: 'token', launchConfig: fullAccess } })
  if (source !== 'unobserved') {
    launchNote.observeStartupOutput(22, 11)
  }
  if ((source === 'recognized' || source === 'recognized-handover') && launchNote.current) {
    launchNote.observeJob(launchNote.current, 22)
  }
  if (source !== 'before-input') {
    launchNote.beforeInput()
  }
  if (source === 'handover' || source === 'recognized-handover') {
    launchNote.current = launchNote.forHandover
  }
  const provider = getLocalPtyProvider()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: main's attach calls only `attach`.
  const surviving = {
    attach: async (id: string) => ({
      id,
      isReattach: true,
      incarnationId,
      ...getDaemonSessionResultMetadata({
        launchAgent,
        launchNote,
        historySeeded: undefined,
        wslDistro: null
      })
    })
  } as unknown as IPtyProvider
  setLocalPtyProvider(surviving)
  const reattachPane = () =>
    registerBoundPty(runtime, 'pty-a', WORKTREE_ID, null, {
      tabId: 'tab-a',
      leafId,
      incarnationId,
      providerReattachLaunchIdentity: { incarnationId, launchAgent },
      reattach: { launchNote: launchNote.forAttach }
    })
  // Windows can't name the agent in front, so it never gets this far.
  using _platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  if (paneFirst) {
    reattachPane()
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: main's attach reads only `runtime`.
    const deps = { runtime } as unknown as PtyRuntimeControllerDeps
    expect(await attachPtyFromRuntimeController(deps, 'pty-a')).toBe(true)
  } finally {
    setLocalPtyProvider(provider)
  }
  const checked = async (times: number) => {
    await vi.waitFor(() => expect(inspectProcess).toHaveBeenCalledTimes(times))
    await new Promise((resolve) => setImmediate(resolve))
  }
  await checked(1)
  const openPane = async () => {
    using _panePlatform = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    reattachPane()
    await checked(2)
  }
  const optionsFor = (id: string) => {
    const command = commandFor(
      { state: 'working', providerSession: { key: 'session_id', id } },
      runtime.parts.launches.getLaunchStatementForPaneKey
    )
    return command?.type === 'sleep' ? command.records?.[0]?.launchConfig : undefined
  }
  return { optionsFor, noteChanges, openPane }
}

it('keeps options across conversations only for the original job after a server restart', async () => {
  const same = await afterMainAttach({ pgid: 22 })
  expect(same.optionsFor('session-b')).toEqual(fullAccess)
  const idle = await afterMainAttach({ pgid: 22 }, 'before-input')
  expect(idle.optionsFor('session-b')).toEqual(fullAccess)
  // Its wrapper shows the `claude` it runs.
  const team = await afterMainAttach({ pgid: 22 }, 'restart', 'claude-agent-teams')
  expect(team.optionsFor('session-b')).toEqual(fullAccess)
  const replacement = await afterMainAttach({ pgid: 33 }, 'recognized')
  expect(replacement.optionsFor('session-b')).toBeUndefined()
  expect(replacement.noteChanges).toEqual([{ retire: 'token' }])
  const unknown = await afterMainAttach({ pgid: 22 }, 'unobserved')
  expect(unknown.optionsFor('session-b')).toBeUndefined()
  expect(unknown.optionsFor('session-a')).toEqual(fullAccess)
})

it('leaves the launch for the pane to settle when only a setup step was seen before the first key', async () => {
  const { optionsFor, noteChanges, openPane } = await afterMainAttach({ pgid: 50 })
  expect(noteChanges).toEqual([])
  expect(optionsFor('session-a')).toEqual(fullAccess)
  expect(optionsFor('session-b')).toBeUndefined()
  await openPane()
  expect(optionsFor('session-b')).toEqual(fullAccess)
})

it("keeps a pane's running check when main's own attach finishes behind it", async () => {
  const { optionsFor } = await afterMainAttach({ pgid: 22 }, 'unobserved', 'claude', true)
  expect(optionsFor('session-b')).toEqual(fullAccess)
})

it('keeps options when a pane reopens on a launch whose job was never seen', async () => {
  const { optionsFor, openPane } = await afterMainAttach({ pgid: 22 }, 'unobserved')
  await openPane()
  expect(optionsFor('session-b')).toEqual(fullAccess)
})

it('never gives an agent typed later the options of one that ended while the server was down', async () => {
  const { optionsFor, noteChanges } = await afterMainAttach({ shell: true, pgid: 11 })
  expect(optionsFor('session-a')).toBeUndefined()
  expect(noteChanges).toEqual([{ retire: 'token' }])
})

it('keeps the options after a server update only for the process group that ran before it', async () => {
  const same = await afterMainAttach({ pgid: 22 }, 'handover')
  expect(same.optionsFor('session-b')).toEqual(fullAccess)
  const other = await afterMainAttach({ pgid: 33 }, 'recognized-handover')
  expect(other.optionsFor('session-b')).toBeUndefined()
  expect(other.optionsFor('session-a')).toBeUndefined()
  expect(other.noteChanges).toEqual([{ retire: 'token' }])
})

it.each([
  { front: { pgid: 50 }, why: 'the agent runs in another group than the unproven one' },
  { front: { pgid: 22, unverifiable: true as const }, why: 'the foreground is unreadable' },
  { front: { pgid: 22, processName: 'wrapper' }, why: 'the program in front is unknown' }
])('leaves the launch for a pane to settle after a server update when $why', async ({ front }) => {
  const { optionsFor, noteChanges, openPane } = await afterMainAttach(front, 'handover')
  expect(noteChanges).toEqual([])
  expect(optionsFor('session-a')).toEqual(fullAccess)
  expect(optionsFor('session-b')).toBeUndefined()
  await openPane()
  expect(noteChanges).toEqual([{ retire: 'token' }])
  expect(optionsFor('session-a')).toBeUndefined()
})

it('drops full access from a status that beats a failed check after an update', async () => {
  const { command, retired } = reattachedDuringCheck(22)
  expect(command).toMatchObject({ type: 'sleep', records: [{ paneKey }] })
  expect(command).not.toHaveProperty('records.0.launchConfig')
  expect(await retired).toEqual({ retire: 'token' })
})

it('keeps the saved options while an ordinary reattach is checked', () => {
  expect(reattachedDuringCheck().command).toMatchObject({ records: [{ launchConfig: fullAccess }] })
})

it("keeps the pane's record through a sessionless done", () => {
  expect(commandFor({})).toBeNull()
})

it("clears the pane's record at a sessionless session boundary", () => {
  expect(commandFor({ sessionBoundary: true })?.type).toBe('wake')
})

it('keeps a live report naming another launch off the held launch settings', () => {
  const { runtime } = setupLayoutOwnerRuntime()
  const savedSettings = { agentArgs: '--model sonnet', agentEnv: {} }
  const heldSettings = { agentArgs: '--model opus', agentEnv: {} }
  registerBoundPty(runtime, 'pty-a', WORKTREE_ID, null, {
    tabId: 'tab-a',
    leafId,
    incarnationId: 'incarnation-b',
    agentLaunchAuthority: {
      launchToken: 'launch-b',
      launchAgent: 'claude',
      launchConfig: heldSettings
    }
  })
  const store = storeOf(runtime)!
  store.parts.sessionSnapshots.setWorkspaceSession(
    {
      ...store.getWorkspaceSession('local'),
      sleepingAgentSessionsByPaneKey: {
        [paneKey]: {
          ...session.sleepingAgentSessionsByPaneKey[paneKey],
          worktreeId: WORKTREE_ID,
          launchConfig: savedSettings
        }
      }
    },
    'local'
  )

  const withSaved = commandFor(
    {
      state: 'working',
      launchToken: 'launch-a',
      providerSession: { key: 'session_id', id: 'session-a' }
    },
    runtime.parts.launches.getLaunchStatementForPaneKey
  )
  expect(withSaved).toMatchObject({ records: [{ launchConfig: savedSettings }] })

  const withoutSaved = commandFor(
    {
      state: 'working',
      launchToken: 'launch-a',
      providerSession: { key: 'session_id', id: 'session-other' }
    },
    runtime.parts.launches.getLaunchStatementForPaneKey
  )
  expect(withoutSaved).toMatchObject({ type: 'sleep', records: [{ paneKey }] })
  expect(withoutSaved).not.toHaveProperty('records.0.launchConfig')
})

it('restores the same terminal copy after its process and launch note are gone', () => {
  const copy = {
    id: 'claude.gateway',
    name: 'Gateway',
    agent: 'claude' as const,
    args: '--verbose',
    env: { GATEWAY: 'yes' }
  }
  const settings = { agentCopies: [copy] }
  const plan = buildAgentStartupPlan({
    ...resolveAgentStartupPlanInputs({
      agent: 'claude',
      settings,
      sessionOptions: { agentCopy: copy.id },
      platform: 'linux',
      shell: 'posix',
      isRemote: false
    }),
    prompt: '',
    allowEmptyPromptLaunch: true
  })!
  const providerSession = { key: 'session_id' as const, id: 'session-a' }
  const live = commandFor({ state: 'working', providerSession }, () => plan.launchConfig)
  if (live?.type !== 'sleep' || !live.records[0]) {
    throw new Error('No checkpoint')
  }
  const checkpoint = live.records[0]
  const [quit] = quitResumeRecords({
    session: { ...session, sleepingAgentSessionsByPaneKey: { [paneKey]: checkpoint } },
    statuses: [{ ...checkpoint, agentType: 'claude' }],
    worktreeIdOf: () => 'wt-a',
    launchConfigOf: () => null,
    capturedAt: 3
  })
  const record = sleepingAgentSessionRecordSchema.parse(
    JSON.parse(JSON.stringify(quit ?? checkpoint))
  )
  const { runtime, store } = setupLayoutOwnerRuntime()
  const resume = () =>
    runtime.parts.launches.resolveMobileSessionResumeCommand(
      { id: 'wt-a', path: '/workspace', connectionId: null, repo: null, folderWorkspace: null },
      record
    )
  Object.assign(store, { getSettings: () => settings })
  Object.assign(copy, { disabled: true })
  const restored = resume()
  expect(restored?.command).toContain('--verbose')
  expect(restored?.env).toMatchObject({ GATEWAY: 'yes' })
  expect(restored?.launchConfig).toMatchObject({ agentCopy: 'claude.gateway' })
  settings.agentCopies = []
  expect(resume).toThrow('Unknown agent copy "claude.gateway"')
})

it('publishes the copy from agent launch before its terminal spawns', async () => {
  const { runtime } = setupLayoutOwnerRuntime()
  const publish = vi.spyOn(runtime.parts.tabEdits.mainLayoutLaunchTabs, 'publish')
  const tab = await publishAgentLaunchTabEarly(
    {
      agent: 'claude',
      surface: 'terminal',
      nativeChatDefault: false,
      target: { kind: 'existing', worktree: `id:${WORKTREE_ID}` },
      sessionOptions: { agentCopy: 'claude.gateway' }
    },
    { runtime }
  )
  tab?.finish()
  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({ launchAgentCopy: 'claude.gateway' })
  )
})

it.each(['published', 'admitted'])(
  'starts a saved copy tab (%s) without a provider session and refuses a missing copy',
  async (route) => {
    const first = setupLayoutOwnerRuntime()
    const pane = { worktreeId: WORKTREE_ID, tabId: 'tab-a', leafId }
    const launch = {
      ...pane,
      launchAgent: 'claude' as const,
      launchAgentCopy: 'claude.gateway',
      viewMode: 'terminal' as const,
      viewer: 'none' as const
    }
    await (route === 'published'
      ? first.runtime.parts.tabEdits.mainLayoutLaunchTabs.publish(launch)
      : spawnInAdmittedPane(
          storeOf(first.runtime),
          { spawn: async () => ({ id: 'pty-copy' }) },
          {
            ...pane,
            cols: 80,
            rows: 24,
            launchAgent: launch.launchAgent,
            launchConfig: { agentCopy: launch.launchAgentCopy, agentArgs: '', agentEnv: {} }
          }
        ))
    const saved = saveWorkspaceLayout(
      loadWorkspaceLayout('local', first.session(), {
        mintId: () => 'unused',
        mintLeafId: () => leafId
      })
    )
    const tab = terminalTabSchema.parse(
      JSON.parse(JSON.stringify(saved.tabsByWorktree[WORKTREE_ID][0]))
    )
    expect(tab.launchAgentCopy).toBe('claude.gateway')
    const restore = (deleted: boolean) => {
      const { runtime, store, spawn } = setupLayoutOwnerRuntime()
      const copy = {
        id: 'claude.gateway',
        name: 'Gateway',
        agent: 'claude',
        args: '--verbose',
        env: { GATEWAY: 'yes' },
        disabled: true
      }
      Object.assign(store, { getSettings: () => ({ agentCopies: deleted ? [] : [copy] }) })
      store.parts.sessionSnapshots.setWorkspaceSession({
        ...saved,
        tabsByWorktree: { [WORKTREE_ID]: [tab] }
      })
      return { started: runtime.parts.restoredPanes.ensureRestoredPaneStarted(pane), spawn }
    }
    const { started, spawn } = restore(false)
    await started
    expect(spawn.mock.calls[0]?.[0]).toMatchObject({
      command: expect.stringContaining('--verbose'),
      env: expect.objectContaining({ GATEWAY: 'yes' }),
      launchConfig: expect.objectContaining({ agentCopy: 'claude.gateway' })
    })
    await expect(restore(true).started).rejects.toThrow('Unknown agent copy "claude.gateway"')
  }
)

it.each(['codex', 'antigravity'] as const)(
  'keeps the %s copy on its own split pane across Restart and reload',
  async (agent) => {
    const first = setupLayoutOwnerRuntime()
    const tabId = 'tab-a'
    const pane = { worktreeId: WORKTREE_ID, tabId, leafId }
    const sibling = '33333333-3333-4333-8333-333333333333'
    const id = `${agent}.gateway`
    await first.runtime.parts.tabEdits.mainLayoutLaunchTabs.publish({
      ...pane,
      launchAgent: agent,
      launchAgentCopy: id,
      viewMode: 'terminal',
      viewer: 'none'
    })
    await first.store.applyLayoutCommand({
      type: 'splitPane',
      workspace: WORKTREE_ID,
      tabId,
      leafId,
      newLeafId: sibling,
      direction: 'vertical'
    })
    const saved = workspaceSessionStateSchema.parse(JSON.parse(JSON.stringify(first.session())))
    const start = (restart: boolean, deleted = false, target = pane) => {
      const { runtime, store, spawn } = setupLayoutOwnerRuntime()
      const copy = { id, agent, name: 'Gateway', args: '--verbose', env: { GATEWAY: 'yes' } }
      Object.assign(store, { getSettings: () => ({ agentCopies: deleted ? [] : [copy] }) })
      store.parts.sessionSnapshots.setWorkspaceSession(saved)
      const panes = runtime.parts.restoredPanes
      const started = restart
        ? panes.startLayoutCommandPane(
            { type: 'restartPane', workspace: WORKTREE_ID, tabId, paneKey, launchAgent: agent },
            target
          )
        : panes.ensureRestoredPaneStarted(target)
      return { started, spawn }
    }
    for (const restart of [true, false]) {
      const { started, spawn } = start(restart)
      await started
      expect(spawn.mock.calls[0]?.[0]).toMatchObject({
        env: expect.objectContaining({ GATEWAY: 'yes' }),
        launchConfig: expect.objectContaining({ agentCopy: id })
      })
      const missing = start(restart, true)
      await expect(missing.started).rejects.toThrow(`Unknown agent copy "${id}"`)
      expect(missing.spawn).not.toHaveBeenCalled()
    }
    const shell = start(false, false, { ...pane, leafId: sibling })
    await shell.started
    expect(shell.spawn.mock.calls[0]?.[0]).not.toHaveProperty('launchConfig.agentCopy')
  }
)

it.each(['opencode', 'opencode2', 'devin', 'muse'] as const)(
  'keeps just the account through live and quit writes during a phone wake of %s',
  async (agent) => {
    const previous = {
      ...session.sleepingAgentSessionsByPaneKey[paneKey],
      agent,
      launchConfig: {
        agentArgs: '--model x',
        agentEnv: { ORCA_DATA_ACCOUNT_ID: 'system', OTHER: 'drop' }
      }
    }
    const args = {
      session: { ...session, sleepingAgentSessionsByPaneKey: { [paneKey]: previous } },
      launchConfigOf: () => null
    }
    const { runtime } = setupLayoutOwnerRuntime()
    const workspace = await runtime.parts.catalog.resolveTerminalWorkspaceLaunchScope(
      `id:${WORKTREE_ID}`
    )
    const wake = runtime.parts.launches.resolveMobileSessionResumeCommand(workspace, previous)!
    expect(wake.env?.ORCA_DATA_ACCOUNT_ID).toBe('system')
    const status = {
      paneKey,
      agentType: wake.launchAgent,
      providerSession: wake.resumeProviderSession,
      prompt: 'go',
      state: 'working' as const,
      updatedAt: 2
    }
    const live = hookStatusResumeCommand({ ...args, status, worktreeId: 'wt-a' })
    const quit = quitResumeRecords({
      ...args,
      statuses: [status],
      worktreeIdOf: () => 'wt-a',
      capturedAt: 3
    })
    const account = { agentArgs: '', agentEnv: { ORCA_DATA_ACCOUNT_ID: 'system' } }
    expect(live?.type === 'sleep' && live.records[0]?.launchConfig).toEqual(account)
    expect(quit[0]?.launchConfig).toEqual(account)
    const other = hookStatusResumeCommand({
      ...args,
      worktreeId: 'wt-a',
      status: { ...status, providerSession: { key: 'session_id', id: 'other' } }
    })
    expect(other?.type === 'sleep' && other.records[0]?.launchConfig).toBeUndefined()
  }
)
