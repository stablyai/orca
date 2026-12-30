import { expect, it } from 'vitest'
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
