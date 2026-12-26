import { expect, it } from 'vitest'
import type {
  SleepingAgentLaunchConfig,
  SleepingAgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import {
  enrichAgentStatusIpcPayload,
  type AgentStatusRuntimeEnrichment
} from '../../../agent-hooks/observations/agent-status-ipc-boundary'
import { AgentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import { toAgentStatusIpcPayload } from '../../../agent-hooks/server/rows/status-ipc-payload'
import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/rows/status-row-types'
import { buildAgentStatusWindowPush } from '../../../agent-hooks/window/agent-status-window-push'
import { createPtyRecord } from '../../agent-senders/agent-sender-associations-test-fixture'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { movedConversationLaunchConfig } from '../../session-lifecycle/projection/manual-pane-recovery'
import {
  conversationLaunchStatement,
  holdLaunch,
  launchStatement,
  recordFreshLaunch,
  recordReattachedLaunch,
  retireLaunch,
  retireReplacedLaunch,
  type PtyLaunchFacts
} from '../launch/launch-evidence'
import { registerBoundPty } from '../layout/bind-first-pane.test-fixture'
import { AgentResumeRecords } from './agent-resume-records'
import {
  hookStatusResumeCommand,
  quitResumeRecords,
  resumeStatusFromHookRow
} from './hook-status-resume-records'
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

it.each([undefined, '', '   '])(
  'a live tokenless report after an ended launch drops saved settings (token=%j)',
  async (secondToken) => {
    const pty = createPtyRecord('p', 'wt-a', 'i2')
    recordFreshLaunch(pty, { agent: 'claude', token: 'A', config: bypass })
    const server = new AgentHookServer()
    let liveEmitted: EnrichedAgentHookEventPayload | undefined
    let liveRow: AgentStatusIpcPayload | undefined
    let savedAfterA: SleepingAgentSessionRecord | undefined
    try {
      server.ingestRemote(
        {
          paneKey,
          worktreeId: 'wt-a',
          source: 'claude',
          launchToken: 'A',
          providerSession: sessionA,
          payload: { agentType: 'claude', state: 'working', prompt: 'first' }
        },
        null
      )
      const firstRow = server.getStatusSnapshotForPane(paneKey)[0]
      const firstStatus = firstRow && resumeStatusFromHookRow(firstRow, undefined)
      const firstCommand =
        firstStatus &&
        hookStatusResumeCommand({
          status: firstStatus,
          session: { ...session, sleepingAgentSessionsByPaneKey: {} },
          worktreeId: 'wt-a',
          launchConfigOf: (report) => conversationLaunchStatement(pty, report)
        })
      savedAfterA = firstCommand?.type === 'sleep' ? firstCommand.records[0] : undefined
      expect(savedAfterA?.launchConfig).toEqual(bypass)

      retireLaunch(pty)
      server.setListener((emitted) => {
        if (!emitted.isReplay) {
          liveEmitted = emitted
        }
      })
      server.ingestRemote(
        {
          paneKey,
          worktreeId: 'wt-a',
          source: 'claude',
          ...(secondToken !== undefined ? { launchToken: secondToken } : {}),
          providerSession: sessionA,
          payload: { agentType: 'claude', state: 'working', prompt: 'manual resume' }
        },
        null
      )
      liveRow = server.getStatusSnapshotForPane(paneKey)[0]
    } finally {
      server.stop()
    }
    if (!liveEmitted || !liveRow || !savedAfterA) {
      throw new Error('Expected live hook row after launch retirement')
    }
    expect(liveEmitted.paneSleep).toBeUndefined()
    const runtime: AgentStatusRuntimeEnrichment = {
      getAgentStatusTerminalHandleForPaneKey: () => undefined,
      getAgentStatusOrchestrationContextForPaneKey: () => undefined,
      getTerminalProcessIncarnation: () => null,
      getConversationLaunchStatement: (report) => conversationLaunchStatement(pty, report)
    }
    const push = buildAgentStatusWindowPush(liveEmitted, runtime)
    expect(push?.statusEvent.launchConfig).toBeNull()
    expect(enrichAgentStatusIpcPayload(liveRow, runtime).launchConfig).toBeNull()

    const sessionWithBypass: WorkspaceSessionState = {
      ...session,
      sleepingAgentSessionsByPaneKey: { [paneKey]: savedAfterA }
    }
    const liveStatus = resumeStatusFromHookRow(liveRow, undefined)
    if (!liveStatus) {
      throw new Error('Expected resume status from live report')
    }
    const hookCommand = hookStatusResumeCommand({
      status: liveStatus,
      session: sessionWithBypass,
      worktreeId: 'wt-a',
      launchConfigOf: (report) => conversationLaunchStatement(pty, report)
    })
    expect(hookCommand?.type).toBe('sleep')
    if (hookCommand?.type === 'sleep') {
      expect(hookCommand.records[0]?.launchConfig).toBeUndefined()
    }

    const sleepCapture = await captureWorktreeSleepResumeRecords({
      worktreeId: 'wt-a',
      paneKeysByPtyId: new Map([['p', [paneKey]]]),
      launchByPtyId: new Map([['p', pty]]),
      readRowsForPane: () => [liveRow],
      previousStatusOf: () => liveRow,
      readSavedRecord: async () => savedAfterA,
      checkAgentPresence: null,
      capturedAt: 9
    })
    const slept = applyWorktreeSleepResumeRecords(sessionWithBypass, sleepCapture, ['p'])
    expect(slept?.sleepingAgentSessionsByPaneKey?.[paneKey]?.launchConfig).toBeUndefined()

    const quit = quitResumeRecords({
      statuses: [liveStatus],
      session: sessionWithBypass,
      worktreeIdOf: () => 'wt-a',
      launchConfigOf: (report) => conversationLaunchStatement(pty, report),
      capturedAt: 9
    })
    expect(quit[0]?.launchConfig).toBeUndefined()

    expect(
      movedConversationLaunchConfig(
        pty,
        { agent: 'claude', providerSession: sessionA },
        [liveRow],
        savedAfterA
      )
    ).toBeUndefined()
  }
)

it('a live report after sleep and wake drops the sleep mark and is judged as live', () => {
  const pty: PtyLaunchFacts = { incarnationId: 'i2' }
  recordFreshLaunch(pty, { agent: 'claude', token: 'A', config: bypass })
  const server = new AgentHookServer()
  let afterWakeRow: AgentStatusIpcPayload | undefined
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
        launchToken: 'A',
        providerSession: sessionA,
        payload: { agentType: 'claude', state: 'working', prompt: 'before sleep' }
      },
      null
    )
    retireLaunch(pty)
    expect(server.settleTerminalPaneSleep(paneKey, 'p', 'i2')).toBe(true)
    const sleptRow = server.getStatusSnapshotForPane(paneKey)[0]
    expect(sleptRow?.paneSleep).toBeDefined()
    expect(conversationLaunchStatement(pty, sleptRow ?? {})).toBeUndefined()

    server.retireSleepingPaneOnSpawn(paneKey, { agentType: 'claude', providerSession: sessionA })
    server.ingestRemote(
      {
        paneKey,
        worktreeId: 'wt-a',
        source: 'claude',
        providerSession: sessionA,
        payload: { agentType: 'claude', state: 'working', prompt: 'typed after wake' }
      },
      null
    )
    afterWakeRow = server.getStatusSnapshotForPane(paneKey)[0]
  } finally {
    server.stop()
  }
  expect(afterWakeRow?.paneSleep).toBeUndefined()
  expect(conversationLaunchStatement(pty, afterWakeRow ?? {})).toBeNull()
})

it('drops old settings on a retired reattach even when sleep has only a saved row', async () => {
  const pty: PtyLaunchFacts = { incarnationId: 'i1' }
  recordReattachedLaunch(pty, 'i1', null)
  expect(conversationLaunchStatement(pty, rowA)).toBeNull()
  const capture = await captureWorktreeSleepResumeRecords({
    worktreeId: 'wt-a',
    paneKeysByPtyId: new Map([['p', [paneKey]]]),
    launchByPtyId: new Map([['p', pty]]),
    readRowsForPane: () => [],
    readSavedRecord: async () => savedA,
    checkAgentPresence: null,
    capturedAt: 9
  })
  const next = applyWorktreeSleepResumeRecords(session, capture, ['p'])
  const record = next?.sleepingAgentSessionsByPaneKey?.[paneKey]
  expect(record?.providerSession).toEqual(sessionA)
  expect(record?.launchConfig).toBeUndefined()
})

it('ended launch answers none for an agent typed after it or a launchless terminal, and unknown for sleep rows', () => {
  const launched: PtyLaunchFacts = { incarnationId: 'i2' }
  recordFreshLaunch(launched, { agent: 'claude', token: 'B', config: bypass })
  retireLaunch(launched)
  expect(
    conversationLaunchStatement(launched, { agentType: 'claude', launchToken: 'B' })
  ).toBeNull()
  expect(conversationLaunchStatement(launched, { agentType: 'claude' })).toBeNull()
  expect(
    conversationLaunchStatement(launched, { agentType: 'claude', launchToken: '   ' })
  ).toBeNull()
  expect(
    conversationLaunchStatement(launched, { agentType: 'claude', paneSleep: { ptyId: 'p' } })
  ).toBeUndefined()
  expect(
    conversationLaunchStatement(launched, { agentType: 'claude', launchToken: 'A' })
  ).toBeNull()

  const plain: PtyLaunchFacts = { incarnationId: 'i1' }
  recordFreshLaunch(plain)
  expect(conversationLaunchStatement(plain, { agentType: 'claude' })).toBeNull()
  expect(conversationLaunchStatement(plain, { agentType: 'claude', launchToken: '' })).toBeNull()
  expect(
    conversationLaunchStatement(plain, { agentType: 'claude', paneSleep: { ptyId: 'p' } })
  ).toBeUndefined()
  expect(conversationLaunchStatement(plain, { agentType: 'claude', launchToken: 'A' })).toBeNull()
})

it('keeps saved settings on live, sleep, and quit after a restarted pane first report and terminal title restatement', async () => {
  const sessionB: SleepingAgentSessionRecord['providerSession'] = {
    key: 'session_id',
    id: 'bbbbbbbb-1111-4111-8111-111111111111'
  }
  const pty: PtyLaunchFacts = { incarnationId: 'i2' }
  recordFreshLaunch(pty, { agent: 'claude', token: 'B', config: bypass })
  const emptySession: WorkspaceSessionState = {
    ...session,
    sleepingAgentSessionsByPaneKey: {}
  }

  const server = new AgentHookServer()
  let firstRow: AgentStatusIpcPayload | undefined
  let restatedWorkingRow: AgentStatusIpcPayload | undefined
  let restatedDoneRow: AgentStatusIpcPayload | undefined
  try {
    server.retirePaneAuthority(paneKey)
    server.ingestRemote(
      {
        paneKey,
        worktreeId: 'wt-a',
        source: 'claude',
        hookEventName: 'UserPromptSubmit',
        launchToken: 'B',
        providerSession: sessionB,
        payload: { agentType: 'claude', state: 'working', prompt: 'first' }
      },
      null
    )
    firstRow = server.getStatusSnapshotForPane(paneKey)[0]
    server.ingestTerminalStatus({
      paneKey,
      worktreeId: 'wt-a',
      payload: { agentType: 'claude', state: 'working', prompt: 'title working' }
    })
    restatedWorkingRow = server.getStatusSnapshotForPane(paneKey)[0]
    server.ingestTerminalStatus({
      paneKey,
      worktreeId: 'wt-a',
      payload: { agentType: 'claude', state: 'done', prompt: 'title done' }
    })
    restatedDoneRow = server.getStatusSnapshotForPane(paneKey)[0]
  } finally {
    server.stop()
  }

  expect(firstRow).toMatchObject({ providerSession: sessionB, launchToken: 'B' })
  expect(restatedWorkingRow).toMatchObject({
    state: 'working',
    providerSession: sessionB,
    launchToken: 'B'
  })
  expect(restatedDoneRow).toMatchObject({
    state: 'done',
    providerSession: sessionB,
    launchToken: 'B'
  })

  for (const row of [firstRow, restatedWorkingRow, restatedDoneRow]) {
    if (!row) {
      throw new Error('expected status row')
    }
    const status = resumeStatusFromHookRow(row, undefined)
    if (!status) {
      throw new Error('expected resume status')
    }

    const hookCommand = hookStatusResumeCommand({
      status,
      session: emptySession,
      worktreeId: 'wt-a',
      launchConfigOf: (report) => conversationLaunchStatement(pty, report)
    })
    expect(hookCommand?.type).toBe('sleep')
    if (hookCommand?.type === 'sleep') {
      expect(hookCommand.records[0]?.launchConfig).toEqual(bypass)
    }

    const sleepCapture = await captureWorktreeSleepResumeRecords({
      worktreeId: 'wt-a',
      paneKeysByPtyId: new Map([['p', [paneKey]]]),
      launchByPtyId: new Map([['p', pty]]),
      readRowsForPane: () => [row],
      previousStatusOf: () => row,
      readSavedRecord: async () => undefined,
      checkAgentPresence: null,
      capturedAt: 9
    })
    const slept = applyWorktreeSleepResumeRecords(emptySession, sleepCapture, ['p'])
    expect(slept?.sleepingAgentSessionsByPaneKey?.[paneKey]?.launchConfig).toEqual(bypass)

    if (row.state !== 'done') {
      const quit = quitResumeRecords({
        statuses: [status],
        session: emptySession,
        worktreeIdOf: () => 'wt-a',
        launchConfigOf: (report) => conversationLaunchStatement(pty, report),
        capturedAt: 9
      })
      expect(quit[0]?.launchConfig).toEqual(bypass)
    }
  }
})

it('keeps A settings through sleep when a second launch clears A saved record between capture and apply', async () => {
  const pty: PtyLaunchFacts = { incarnationId: 'i2' }
  recordFreshLaunch(pty, { agent: 'claude', token: 'B', config: bypass })
  const capture = await captureWorktreeSleepResumeRecords({
    worktreeId: 'wt-a',
    paneKeysByPtyId: new Map([['p', [paneKey]]]),
    launchByPtyId: new Map([['p', pty]]),
    readRowsForPane: () => [rowA],
    previousStatusOf: () => rowA,
    readSavedRecord: async () => savedA,
    checkAgentPresence: null,
    capturedAt: 9
  })

  // B starts in the same terminal and emits a sessionless boundary status while the PTY is stopping.
  const clearStatus = resumeStatusFromHookRow(
    {
      paneKey,
      worktreeId: 'wt-a',
      agentType: 'claude',
      state: 'done',
      prompt: '',
      connectionId: null,
      receivedAt: 10,
      stateStartedAt: 10,
      sessionBoundary: true,
      launchToken: 'B'
    },
    undefined
  )
  if (!clearStatus) {
    throw new Error('Expected boundary status')
  }
  const clearCommand = hookStatusResumeCommand({
    status: clearStatus,
    session,
    worktreeId: 'wt-a',
    launchConfigOf: (report) => conversationLaunchStatement(pty, report)
  })
  expect(clearCommand?.type).toBe('wake')
  const { [paneKey]: _cleared, ...remaining } = session.sleepingAgentSessionsByPaneKey ?? {}
  const afterClear: WorkspaceSessionState = {
    ...session,
    sleepingAgentSessionsByPaneKey: remaining
  }

  const next = applyWorktreeSleepResumeRecords(afterClear, capture, ['p'])
  expect(next?.sleepingAgentSessionsByPaneKey?.[paneKey]?.launchConfig).toEqual(settingsA)
})

it('keeps settings written during sleep when a finished report retains the old clocks', async () => {
  const pty: PtyLaunchFacts = { incarnationId: 'i2' }
  recordFreshLaunch(pty, { agent: 'claude', token: 'B', config: bypass })
  const capture = await captureWorktreeSleepResumeRecords({
    worktreeId: 'wt-a',
    paneKeysByPtyId: new Map([['p', [paneKey]]]),
    launchByPtyId: new Map([['p', pty]]),
    readRowsForPane: () => [rowA],
    readSavedRecord: async () => savedA,
    checkAgentPresence: null,
    capturedAt: 9
  })

  const updated = { agentArgs: '--latest', agentEnv: { LATEST: '1' } }
  const next = applyWorktreeSleepResumeRecords(
    {
      ...session,
      sleepingAgentSessionsByPaneKey: {
        [paneKey]: { ...savedA, origin: 'worktree-sleep', state: 'done', launchConfig: updated }
      }
    },
    capture,
    ['p']
  )
  expect(next?.sleepingAgentSessionsByPaneKey?.[paneKey]?.launchConfig).toEqual(updated)
})

it('keeps saved launch settings on live, quit, and sleep after PTY exit retirement but clears them after command finish', async () => {
  const sessionB: SleepingAgentSessionRecord['providerSession'] = {
    key: 'session_id',
    id: 'bbbbbbbb-2222-4222-8222-222222222222'
  }
  const runCase = async (
    mode: 'pty-exit' | 'command-finish',
    secondToken: string | undefined,
    secondSession: SleepingAgentSessionRecord['providerSession'] = sessionA
  ) => {
    let workspaceSession: WorkspaceSessionState = {
      ...session,
      sleepingAgentSessionsByPaneKey: {}
    }
    const store = partialRuntimeStore({
      getWorkspaceSession: () => workspaceSession,
      parts: {
        sessionSnapshots: {
          setWorkspaceSession: (next: WorkspaceSessionState) => {
            workspaceSession = next
          }
        }
      },
      applyLayoutCommand: async (cmd) => {
        if (cmd.type === 'sleep') {
          workspaceSession = {
            ...workspaceSession,
            sleepingAgentSessionsByPaneKey: {
              ...workspaceSession.sleepingAgentSessionsByPaneKey,
              [paneKey]: cmd.records[0]
            }
          }
        }
        return { ok: true, result: {} }
      }
    })
    const server = new AgentHookServer()
    const runtime = new OrcaRuntimeService(store, undefined, {
      retireAgentHookCompatibilityAuthority: (key, opts) => server.retireProcessAuthority(key, opts)
    })
    registerBoundPty(runtime, 'p', 'wt-a', null, {
      tabId: 'tab-a',
      leafId: '22222222-2222-4222-8222-222222222222',
      incarnationId: 'i1',
      agentLaunchAuthority: {
        launchToken: 'A',
        launchAgent: 'codex',
        launchConfig: settingsA
      }
    })
    const pty = runtime.parts.records.ptysById.get('p')
    if (!pty) {
      throw new Error('Expected registered PTY')
    }
    const writer = new AgentResumeRecords({
      getStore: () => store,
      getWorkspaceSessionHostIdsForTab: () => ['local'],
      getWorkspaceSessionHostIdForWorktree: () => 'local',
      getTerminalWorktreeIdForPaneKey: () => 'wt-a',
      getConversationLaunchStatement: (report) =>
        runtime.parts.launches.getConversationLaunchStatement(report)
    })
    server.subscribeEnrichedStatus((event) => {
      writer.recordStatus(toAgentStatusIpcPayload(event))
    })
    try {
      server.ingestRemote(
        {
          paneKey,
          worktreeId: 'wt-a',
          source: 'codex',
          hookEventName: 'UserPromptSubmit',
          launchToken: 'A',
          providerSession: sessionA,
          payload: { agentType: 'codex', state: 'working', prompt: 'first' }
        },
        null
      )
      await writer.inOrder(async () => {})
      expect(workspaceSession.sleepingAgentSessionsByPaneKey?.[paneKey]?.launchConfig).toEqual(
        settingsA
      )

      runtime.parts.orchestration.retirePtyAgentLaunchAuthority(
        'p',
        mode === 'command-finish' ? true : undefined
      )
      if (mode === 'pty-exit') {
        // Repeated retirement must keep the PTY exit fact.
        runtime.parts.orchestration.retirePtyAgentLaunchAuthority('p', true)
        runtime.parts.records.terminalIdentity.setPtyConnected(pty, false)
      }

      server.ingestRemote(
        {
          paneKey,
          worktreeId: 'wt-a',
          source: 'codex',
          hookEventName: 'UserPromptSubmit',
          ...(secondToken !== undefined ? { launchToken: secondToken } : {}),
          providerSession: secondSession,
          payload: { agentType: 'codex', state: 'working', prompt: 'second' }
        },
        null
      )
      if (mode === 'pty-exit') {
        runtime.parts.records.terminalIdentity.removePty('p')
      }
      await writer.inOrder(async () => {})

      const live = workspaceSession.sleepingAgentSessionsByPaneKey?.[paneKey]
      const current = server.getStatusSnapshotForPane(paneKey)[0]
      if (!current) {
        throw new Error('Expected live hook row')
      }
      const capture = await captureWorktreeSleepResumeRecords({
        worktreeId: 'wt-a',
        paneKeysByPtyId: new Map([['p', [paneKey]]]),
        launchByPtyId: new Map([
          ['p', runtime.parts.records.getPtyRecordForPaneKey(paneKey) ?? undefined]
        ]),
        readRowsForPane: () => [current],
        readSavedRecord: async () => live,
        checkAgentPresence: null,
        capturedAt: 9
      })
      const slept = applyWorktreeSleepResumeRecords(workspaceSession, capture, ['p'])
        ?.sleepingAgentSessionsByPaneKey?.[paneKey]
      const status = resumeStatusFromHookRow(current, undefined)
      const quit = status
        ? quitResumeRecords({
            statuses: [status],
            session: workspaceSession,
            worktreeIdOf: () => 'wt-a',
            launchConfigOf: (report) =>
              runtime.parts.launches.getConversationLaunchStatement(report),
            capturedAt: 9
          })[0]
        : undefined
      return { live, slept, quit }
    } finally {
      server.stop()
    }
  }

  const afterExit = await runCase('pty-exit', 'A')
  expect(afterExit.live).toMatchObject({ providerSession: sessionA, launchConfig: settingsA })
  expect(afterExit.slept).toMatchObject({ providerSession: sessionA, launchConfig: settingsA })
  expect(afterExit.quit).toMatchObject({ providerSession: sessionA, launchConfig: settingsA })

  const otherSession = await runCase('pty-exit', 'A', sessionB)
  expect(otherSession.live?.providerSession).toEqual(sessionB)
  expect(otherSession.live?.launchConfig).toBeUndefined()

  for (const token of ['A', undefined]) {
    const livingShell = await runCase('command-finish', token)
    expect(livingShell.live?.providerSession).toEqual(sessionA)
    expect(livingShell.live?.launchConfig).toBeUndefined()
    expect(livingShell.slept?.launchConfig).toBeUndefined()
    expect(livingShell.quit?.launchConfig).toBeUndefined()
  }
})

it('retireReplacedLaunch marks the ended incarnation exited and keeps launchStatement gone', () => {
  const pty: PtyLaunchFacts = { incarnationId: 'i1' }
  recordFreshLaunch(pty, { agent: 'codex', token: 'A', config: settingsA })
  retireReplacedLaunch(pty, 'i2')

  expect(conversationLaunchStatement(pty, { agentType: 'codex', launchToken: 'A' })).toBeUndefined()
  expect(conversationLaunchStatement(pty, { agentType: 'codex' })).toBeUndefined()
  expect(launchStatement(pty, 'codex')).toBeNull()

  retireLaunch(pty, 'i1')
  expect(conversationLaunchStatement(pty, { agentType: 'codex', launchToken: 'A' })).toBeUndefined()

  pty.incarnationId = 'i2'
  const freshConfig: SleepingAgentLaunchConfig = { agentArgs: '', agentEnv: {} }
  recordFreshLaunch(pty, { agent: 'codex', token: 'B', config: freshConfig })
  expect(conversationLaunchStatement(pty, { agentType: 'codex', launchToken: 'B' })).toEqual(
    freshConfig
  )
})
