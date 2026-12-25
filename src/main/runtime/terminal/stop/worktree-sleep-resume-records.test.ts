import { expect, it } from 'vitest'
import type {
  SleepingAgentLaunchConfig,
  SleepingAgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { recordFreshLaunch, type PtyLaunchFacts } from '../launch/launch-evidence'
import {
  applyWorktreeSleepResumeRecords,
  captureWorktreeSleepResumeRecords
} from './worktree-sleep-resume-records'

const paneKey = 'tab-a:22222222-2222-4222-8222-222222222222'
const sessionA: SleepingAgentSessionRecord['providerSession'] = {
  key: 'session_id',
  id: 'aaaaaaaa-1111-4111-8111-111111111111'
}
const settingsA: SleepingAgentLaunchConfig = {
  agentArgs: '--own',
  agentEnv: { OWN: '1' }
}
const bypass: SleepingAgentLaunchConfig = {
  agentArgs: '--dangerously-skip-permissions',
  agentEnv: { WIDE: '1' }
}

const savedA: SleepingAgentSessionRecord = {
  paneKey,
  tabId: 'tab-a',
  worktreeId: 'wt-a',
  agent: 'claude',
  providerSession: sessionA,
  prompt: 'p',
  state: 'working',
  capturedAt: 1,
  updatedAt: 1,
  origin: 'live',
  launchConfig: settingsA
}

const session: WorkspaceSessionState = {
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
  sleepingAgentSessionsByPaneKey: { [paneKey]: savedA }
}

const rowA: AgentStatusIpcPayload = {
  paneKey,
  worktreeId: 'wt-a',
  agentType: 'claude',
  state: 'working',
  prompt: 'p',
  connectionId: null,
  receivedAt: 5,
  stateStartedAt: 5,
  providerSession: sessionA,
  launchToken: 'A'
}

it.each([rowA, { ...rowA, providerSession: undefined, launchToken: 'B' }])(
  'sleep keeps the settings of the reported or retained conversation',
  async (row) => {
    const pty: PtyLaunchFacts = { incarnationId: 'i2' }
    recordFreshLaunch(pty, { agent: 'claude', token: 'B', config: bypass })
    const capture = await captureWorktreeSleepResumeRecords({
      worktreeId: 'wt-a',
      paneKeysByPtyId: new Map([['p', [paneKey]]]),
      launchByPtyId: new Map([['p', pty]]),
      readRowsForPane: () => [row],
      previousStatusOf: () => rowA,
      readSavedRecord: async () => savedA,
      checkAgentPresence: null,
      capturedAt: 9
    })
    const next = applyWorktreeSleepResumeRecords(session, capture, ['p'])
    expect(next?.sleepingAgentSessionsByPaneKey?.[paneKey]?.launchConfig).toEqual(settingsA)
  }
)
