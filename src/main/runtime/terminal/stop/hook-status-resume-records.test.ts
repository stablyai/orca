import { expect, it } from 'vitest'
import type { SleepingAgentLaunchConfig } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  conversationLaunchStatement,
  recordFreshLaunch,
  type PtyLaunchFacts
} from '../launch/launch-evidence'
import { hookStatusResumeCommand, resumeStatusFromHookRow } from './hook-status-resume-records'

const paneKey = 'tab-a:22222222-2222-4222-8222-222222222222'
const settingsA: SleepingAgentLaunchConfig = {
  agentArgs: '--own',
  agentEnv: { OWN: '1' }
}
const bypass: SleepingAgentLaunchConfig = {
  agentArgs: '--dangerously-skip-permissions',
  agentEnv: { WIDE: '1' }
}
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
      launchConfig: settingsA
    }
  }
}

function commandFor(row: Partial<AgentStatusIpcPayload>) {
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
    launchConfigOf: () => undefined
  })
}

it("keeps the pane's record through a sessionless done", () => {
  expect(commandFor({})).toBeNull()
})

it("clears the pane's record at a sessionless session boundary", () => {
  expect(commandFor({ sessionBoundary: true })?.type).toBe('wake')
})

it("keeps an earlier conversation's settings when a sessionless report borrows its session", () => {
  const pty: PtyLaunchFacts = { incarnationId: 'i2' }
  recordFreshLaunch(pty, { agent: 'claude', token: 'B', config: bypass })
  const previous = resumeStatusFromHookRow(
    {
      paneKey,
      agentType: 'claude',
      state: 'working',
      prompt: 'p',
      connectionId: null,
      receivedAt: 2,
      stateStartedAt: 2,
      providerSession: { key: 'session_id', id: 'session-a' },
      launchToken: 'A'
    },
    undefined
  )
  const status = resumeStatusFromHookRow(
    {
      paneKey,
      agentType: 'claude',
      state: 'working',
      prompt: 'p2',
      connectionId: null,
      receivedAt: 3,
      stateStartedAt: 3,
      launchToken: 'B'
    },
    previous ?? undefined
  )
  expect(status).not.toBeNull()
  if (!status) {
    return
  }
  const command = hookStatusResumeCommand({
    status,
    session,
    worktreeId: 'wt-a',
    launchConfigOf: (report) => conversationLaunchStatement(pty, report)
  })
  expect(command?.type).toBe('sleep')
  if (command?.type === 'sleep') {
    expect(command.records[0]?.launchConfig).toEqual(settingsA)
  }
})
