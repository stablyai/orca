import { afterEach, expect, it } from 'vitest'
import type {
  SleepingAgentLaunchConfig,
  SleepingAgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-resume'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { syncCustomCliProcessConfigs } from '#shared/agent-status/process/custom-cli-process-registry'
import type { PtyLaunchFacts } from '../launch/launch-evidence'
import {
  applyWorktreeSleepResumeRecords,
  captureWorktreeSleepResumeRecords
} from './worktree-sleep-resume-records'

const WORKTREE_ID = 'repo-1::/workspace'
const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
const FIRST_SETTINGS: SleepingAgentLaunchConfig = { agentArgs: '--model sonnet', agentEnv: {} }
const SECOND_SETTINGS: SleepingAgentLaunchConfig = { agentArgs: '--model opus', agentEnv: {} }

const heldLaunch: PtyLaunchFacts = {
  incarnationId: 'inc-2',
  launchEvidence: {
    kind: 'held',
    incarnationId: 'inc-2',
    agent: 'claude',
    token: 'launch-2',
    config: SECOND_SETTINGS
  }
}

const tokenlessRow: AgentStatusIpcPayload = {
  paneKey: PANE_KEY,
  agentType: 'claude',
  state: 'done',
  prompt: '',
  connectionId: null,
  receivedAt: 20,
  stateStartedAt: 20,
  providerSession: { key: 'session_id', id: 'session-1' }
}

const savedFirstSession: SleepingAgentSessionRecord = {
  paneKey: PANE_KEY,
  tabId: 'tab-1',
  worktreeId: WORKTREE_ID,
  agent: 'claude',
  providerSession: { key: 'session_id', id: 'session-1' },
  prompt: '',
  state: 'done',
  capturedAt: 10,
  updatedAt: 10,
  origin: 'live',
  launchConfig: FIRST_SETTINGS
}

function captureSleep(
  savedRecord: SleepingAgentSessionRecord | undefined,
  launch: PtyLaunchFacts = heldLaunch,
  row = tokenlessRow
) {
  return captureWorktreeSleepResumeRecords({
    worktreeId: WORKTREE_ID,
    paneKeysByPtyId: new Map([['pty-1', [PANE_KEY]]]),
    launchByPtyId: new Map([['pty-1', launch]]),
    readRowsForPane: () => [row],
    readSavedRecord: async () => savedRecord,
    checkAgentPresence: null,
    capturedAt: 30
  })
}

it('keeps a tokenless row on its own saved settings while another launch is held', async () => {
  const capture = await captureSleep(savedFirstSession)
  expect(capture.get('pty-1')?.records[0]?.launchConfig).toEqual(FIRST_SETTINGS)
})

it('uses the held launch settings for a tokenless row with no saved record', async () => {
  const capture = await captureSleep(undefined)
  expect(capture.get('pty-1')?.records[0]?.launchConfig).toEqual(SECOND_SETTINGS)
})

it('only keeps the account of the same conversation on host sleep without a held launch', async () => {
  const agent = 'muse'
  const saved = {
    ...savedFirstSession,
    agent,
    launchConfig: {
      agentArgs: '--trust-workspace',
      agentEnv: { ORCA_DATA_ACCOUNT_ID: 'account-a', OTHER: 'drop' }
    }
  } as const
  const capture = await captureSleep(
    saved,
    { incarnationId: 'inc-2', launchEvidence: { kind: 'gone', incarnationId: 'inc-2' } },
    { ...tokenlessRow, agentType: agent }
  )
  expect(capture.get('pty-1')?.records[0]?.launchConfig).toEqual({
    agentArgs: '',
    agentEnv: { ORCA_DATA_ACCOUNT_ID: 'account-a' }
  })
})

it('keeps the same saved copy on host sleep when its launch is gone', async () => {
  const launchConfig = { ...FIRST_SETTINGS, agentCopy: 'claude.work' }
  const capture = await captureSleep(
    { ...savedFirstSession, launchConfig },
    { incarnationId: 'inc-2', launchEvidence: { kind: 'gone', incarnationId: 'inc-2' } }
  )
  expect(capture.get('pty-1')?.records[0]?.launchConfig).toEqual(launchConfig)
})

afterEach(() => {
  syncCustomCliProcessConfigs([])
})

it.each([
  {
    pane: 'a live row',
    rows: [{ ...tokenlessRow, agentType: 'claude-work' }],
    launch: heldLaunch
  },
  {
    pane: 'no row or launch',
    rows: [],
    launch: { incarnationId: null, launchEvidence: { kind: 'gone', incarnationId: null } }
  }
] satisfies { pane: string; rows: AgentStatusIpcPayload[]; launch: PtyLaunchFacts }[])(
  'keeps a slept custom agent off the plain Claude login with $pane',
  async ({ rows, launch }) => {
    syncCustomCliProcessConfigs([
      {
        id: 'claude-work',
        name: 'Claude Work',
        command: 'claude',
        args: [],
        env: { CLAUDE_CONFIG_DIR: '/work' },
        promptInjectionMode: 'argv',
        hookPreset: 'claude-hooks'
      }
    ])
    const saved: SleepingAgentSessionRecord = {
      ...savedFirstSession,
      launchConfig: { agentArgs: '', agentEnv: { ORCA_CUSTOM_CLI_AGENT_ID: 'claude-work' } }
    }
    const capture = await captureWorktreeSleepResumeRecords({
      worktreeId: WORKTREE_ID,
      paneKeysByPtyId: new Map([['pty-1', [PANE_KEY]]]),
      launchByPtyId: new Map([['pty-1', launch]]),
      readRowsForPane: () => rows,
      readSavedRecord: async () => saved,
      checkAgentPresence: null,
      capturedAt: 30
    })
    const session = applyWorktreeSleepResumeRecords(
      {
        ...getDefaultWorkspaceSession(),
        tabsByWorktree: {
          [WORKTREE_ID]: [
            {
              id: 'tab-1',
              ptyId: 'pty-1',
              worktreeId: WORKTREE_ID,
              title: 'Claude Work',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 1
            }
          ]
        },
        sleepingAgentSessionsByPaneKey: { [PANE_KEY]: saved }
      },
      capture,
      ['pty-1']
    )
    expect(session?.sleepingAgentSessionsByPaneKey?.[PANE_KEY]).toMatchObject({
      agent: 'claude',
      origin: 'worktree-sleep',
      launchConfig: { agentArgs: '', agentEnv: { ORCA_CUSTOM_CLI_AGENT_ID: 'claude-work' } }
    })
  }
)
