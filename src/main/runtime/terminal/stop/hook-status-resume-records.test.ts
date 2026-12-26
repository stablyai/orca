import { expect, it } from 'vitest'
import { SessionLaunchNote } from '../../../daemon/sessions/session-launch-note'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'
import { registerBoundPty } from '../layout/bind-first-pane.test-fixture'
import {
  hookStatusResumeCommand,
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
function reattachedDuringCheck(handoverPgid?: number, shell = false) {
  const { runtime } = setupLayoutOwnerRuntime()
  const retired = new Promise<unknown>((resolve) => {
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      setLaunchNote: (_ptyId, change) => resolve(change),
      confirmShellForeground: async () => shell,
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
          foregroundKind: shell ? 'shell' : 'non-shell',
          processName: shell ? 'bash' : 'claude',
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
  const report = () =>
    commandFor(
      {
        launchToken: 'token',
        state: 'working',
        providerSession: { key: 'session_id', id: 'session-a' }
      },
      runtime.parts.launches.getConversationLaunchStatement
    )
  return { command: report(), retired, report }
}

it('drops saved options before a replaced job is detected after two transfers', async () => {
  const first = new SessionLaunchNote()
  first.change({ arm: { launchToken: 'token', launchConfig: fullAccess } })
  first.observeStartupOutput(22, 2)
  first.beforeInput()
  const second = new SessionLaunchNote()
  second.current = first.forHandover
  second.observeStartupOutput(33, 2)
  second.beforeInput()
  const { command, retired } = reattachedDuringCheck(second.forHandover?.handoverPgid)
  expect(command).toMatchObject({ type: 'sleep', records: [{ paneKey }] })
  expect(command).not.toHaveProperty('records.0.launchConfig')
  expect(await retired).toEqual({ retire: 'token' })
})

it('drops saved options when the transferred job ID is invalid', async () => {
  const { command, retired } = reattachedDuringCheck(0)
  expect(command).toMatchObject({ records: [{ paneKey }] })
  expect(command).not.toHaveProperty('records.0.launchConfig')
  expect(await retired).toEqual({ retire: 'token' })
})

it('drops saved options on an inherited token after the shell returns', async () => {
  const { report, retired } = reattachedDuringCheck(undefined, true)
  expect(await retired).toEqual({ retire: 'token' })
  const resumed = report()
  expect(resumed).toMatchObject({ records: [{ paneKey }] })
  expect(resumed).not.toHaveProperty('records.0.launchConfig')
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
