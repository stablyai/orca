import { expect, it } from 'vitest'
import type {
  SleepingAgentLaunchConfig,
  SleepingAgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { AgentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { toAgentStatusIpcPayload } from '../../../agent-hooks/server/server-status-identity'
import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/server-types'
import { buildAgentStatusWindowPush } from '../../../agent-hooks/window/agent-status-window-push'
import {
  conversationLaunchStatement,
  holdLaunch,
  recordFreshLaunch,
  retireLaunch,
  type PtyLaunchFacts
} from '../launch/launch-evidence'
import { hookStatusResumeCommand, resumeStatusFromHookRow } from './hook-status-resume-records'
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

function readPushedLaunchStatement(value: unknown): SleepingAgentLaunchConfig | null | undefined {
  if (value === null || value === undefined) {
    return value
  }
  if (
    typeof value === 'object' &&
    'agentArgs' in value &&
    typeof value.agentArgs === 'string' &&
    'agentEnv' in value &&
    typeof value.agentEnv === 'object' &&
    value.agentEnv !== null
  ) {
    const agentEnv: Record<string, string> = {}
    for (const [key, entry] of Object.entries(value.agentEnv)) {
      if (typeof entry === 'string') {
        agentEnv[key] = entry
      }
    }
    return { agentArgs: value.agentArgs, agentEnv }
  }
  throw new Error('Unexpected launchConfig payload')
}

it.each([
  {
    name: 'a silent second launch',
    launchToken: 'A',
    seedPty: (pty: PtyLaunchFacts) =>
      recordFreshLaunch(pty, { agent: 'claude', token: 'B', config: bypass })
  },
  {
    name: 'a hydrated row without a token after an update',
    launchToken: undefined,
    seedPty: (pty: PtyLaunchFacts) =>
      holdLaunch(pty, 'i2', { agent: 'claude', token: 'A', config: settingsA })
  }
])(
  'status push after launch retirement during sleep keeps saved settings for $name',
  async ({ launchToken, seedPty }) => {
    const pty: PtyLaunchFacts = { incarnationId: 'i2' }
    seedPty(pty)
    const server = new AgentHookServer()
    let settled: EnrichedAgentHookEventPayload | undefined
    let capture: Awaited<ReturnType<typeof captureWorktreeSleepResumeRecords>>
    try {
      server.setTerminalPaneLifecycle({
        ownsProcess: () => true,
        isStopping: () => false,
        isReversibleStop: () => true,
        isPlaced: () => true
      })
      server.ingestRemote(
        {
          paneKey,
          worktreeId: 'wt-a',
          source: 'claude',
          ...(launchToken ? { launchToken } : {}),
          providerSession: sessionA,
          payload: { agentType: 'claude', state: 'working', prompt: 'p' }
        },
        null
      )
      const liveRow = server.getStatusSnapshotForPane(paneKey)[0]
      expect(liveRow).toBeDefined()
      capture = await captureWorktreeSleepResumeRecords({
        worktreeId: 'wt-a',
        paneKeysByPtyId: new Map([['p', [paneKey]]]),
        launchByPtyId: new Map([['p', pty]]),
        readRowsForPane: () => (liveRow ? [liveRow] : []),
        previousStatusOf: () => liveRow,
        readSavedRecord: async () => savedA,
        checkAgentPresence: null,
        capturedAt: 9
      })
      retireLaunch(pty)
      server.setListener((emitted) => {
        settled = emitted
      })
      expect(server.settleTerminalPaneSleep(paneKey, 'p', 'i2')).toBe(true)
    } finally {
      server.stop()
    }
    if (!settled) {
      throw new Error('Expected settled sleep status push')
    }
    expect(settled.launchToken).toBeUndefined()
    const push = buildAgentStatusWindowPush(settled, {
      getConversationLaunchStatement: (report) => conversationLaunchStatement(pty, report)
    })
    const statement = readPushedLaunchStatement(push?.statusEvent.launchConfig)
    const pushedStatus = resumeStatusFromHookRow(toAgentStatusIpcPayload(settled), undefined)
    if (!pushedStatus) {
      throw new Error('Expected resume status from sleep push')
    }
    const command = hookStatusResumeCommand({
      status: pushedStatus,
      session,
      worktreeId: 'wt-a',
      launchConfigOf: () => statement
    })
    const afterPush: WorkspaceSessionState =
      command?.type === 'sleep'
        ? {
            ...session,
            sleepingAgentSessionsByPaneKey: {
              ...session.sleepingAgentSessionsByPaneKey,
              [paneKey]: command.records[0]
            }
          }
        : session
    const next = applyWorktreeSleepResumeRecords(afterPush, capture, ['p'])
    expect(next?.sleepingAgentSessionsByPaneKey?.[paneKey]?.launchConfig).toEqual(settingsA)
    expect(afterPush.sleepingAgentSessionsByPaneKey?.[paneKey]?.launchConfig).toEqual(settingsA)
    expect(push?.statusEvent.launchConfig).toBeUndefined()
  }
)

it('ended launch answers none for an agent typed after it or a launchless terminal', () => {
  const launched: PtyLaunchFacts = { incarnationId: 'i2' }
  recordFreshLaunch(launched, { agent: 'claude', token: 'B', config: bypass })
  retireLaunch(launched)
  expect(
    conversationLaunchStatement(launched, { agentType: 'claude', launchToken: 'B' })
  ).toBeNull()
  expect(conversationLaunchStatement(launched, { agentType: 'claude' })).toBeUndefined()
  expect(
    conversationLaunchStatement(launched, { agentType: 'claude', launchToken: 'A' })
  ).toBeUndefined()

  const plain: PtyLaunchFacts = { incarnationId: 'i1' }
  recordFreshLaunch(plain)
  expect(conversationLaunchStatement(plain, { agentType: 'claude' })).toBeNull()
  expect(conversationLaunchStatement(plain, { agentType: 'claude', launchToken: '' })).toBeNull()
  expect(
    conversationLaunchStatement(plain, { agentType: 'claude', launchToken: 'A' })
  ).toBeUndefined()
})
