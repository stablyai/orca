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
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'
import { registerBoundPty, storeOf } from '../layout/bind-first-pane.test-fixture'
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
