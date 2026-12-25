import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../agent-hook-server'
import { LAST_STATUS_FILE_VERSION } from '../server-constants'
import {
  buildBody,
  FRESH_PANE,
  GOOD_PANE,
  OLD_PANE,
  PANE,
  postHookEvent
} from './server.test-fixtures'
import * as tmuxProbe from '../../../../shared/agent-hook-listener/presence/tmux-host-attachment-probe'
import { resolveVisibleStateStartedAt } from '../../../../shared/agent-status/lifecycle/agent-visible-state-started-at'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentStatusStructuredSessionSubject } from '../../../../shared/agent-status/contracts/agent-status-subject'

const BASE_TIME = 1_794_657_600_000
const SESSION_ID = '11111111-1111-4111-8111-111111111111'
const STRUCTURED_SUBJECT: AgentStatusStructuredSessionSubject = {
  kind: 'structured-session',
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'wt-1',
  workspaceKind: 'git-worktree',
  sessionId: SESSION_ID
}
const STRUCTURED_PANE = chatPaneKey(SESSION_ID)

function structuredSummary(
  overrides: Partial<AgentSessionStatusSummary> &
    Pick<AgentSessionStatusSummary, 'status' | 'updatedAt'>
): AgentSessionStatusSummary {
  return {
    sessionId: SESSION_ID,
    workspaceId: 'wt-1',
    agent: 'codex',
    hostExecutionOwned: true,
    latestPrompt: 'Check the worker dock',
    ...overrides
  }
}

describe('AgentHookServer visibleStateStartedAt across ingestion lanes', () => {
  let server: AgentHookServer

  beforeEach(async () => {
    vi.useFakeTimers({ now: BASE_TIME, toFake: ['Date'] })
    server = new AgentHookServer()
    await server.start({ env: 'production' })
  })

  afterEach(async () => {
    await server.stop()
    vi.useRealTimers()
  })

  it('tracks follow-up turns and avoids backdating on structured approval resumes', () => {
    const t0 = BASE_TIME
    const t1 = BASE_TIME + 60_000
    const t2 = BASE_TIME + 120_000
    const t3 = BASE_TIME + 180_000
    const t4 = BASE_TIME + 240_000

    server.ingestStructuredStatus(
      structuredSummary({ status: 'working', statusStartedAt: t0, updatedAt: t0 }),
      STRUCTURED_SUBJECT
    )
    expect(server.getStatusSnapshotForPane(STRUCTURED_PANE)[0]).toMatchObject({
      state: 'working',
      stateStartedAt: t0,
      visibleStateStartedAt: t0
    })

    // Approval prompt pauses the turn at t1; approving resumes the same turn at t2 with statusStartedAt still t0.
    server.ingestStructuredStatus(
      structuredSummary({ status: 'attention', statusStartedAt: t1, updatedAt: t1 }),
      STRUCTURED_SUBJECT
    )
    server.ingestStructuredStatus(
      structuredSummary({ status: 'working', statusStartedAt: t0, updatedAt: t2 }),
      STRUCTURED_SUBJECT
    )
    expect(server.getStatusSnapshotForPane(STRUCTURED_PANE)[0]).toMatchObject({
      state: 'working',
      stateStartedAt: t0,
      visibleStateStartedAt: t2
    })

    // Turn finishes at t3, then a follow-up turn begins at t4.
    server.ingestStructuredStatus(
      structuredSummary({ status: 'idle', statusStartedAt: t3, updatedAt: t3 }),
      STRUCTURED_SUBJECT
    )
    server.ingestStructuredStatus(
      structuredSummary({ status: 'working', statusStartedAt: t4, updatedAt: t4 + 2_000 }),
      STRUCTURED_SUBJECT
    )
    expect(server.getStatusSnapshotForPane(STRUCTURED_PANE)[0]).toMatchObject({
      state: 'working',
      stateStartedAt: t4,
      visibleStateStartedAt: t4
    })
  })

  it('uses observedAt on structured child-held working -> monitoring -> done transitions with frozen summary.updatedAt', () => {
    const t0 = BASE_TIME
    const tLeadStop = BASE_TIME + 60_000
    const tMonitoring = BASE_TIME + 300_000
    const tDone = BASE_TIME + 600_000
    const tFollowUp = BASE_TIME + 660_000

    server.ingestStructuredStatus(
      structuredSummary({ status: 'working', statusStartedAt: t0, updatedAt: t0 }),
      STRUCTURED_SUBJECT
    )
    server.structuredChildWork.ingest(
      STRUCTURED_SUBJECT,
      [
        {
          type: 'live',
          observedAt: t0 + 10_000,
          child: {
            handle: { idKind: 'task_id', id: 'agent-1' },
            kind: 'agent',
            residency: 'background',
            state: 'working',
            stoppable: true
          }
        },
        {
          type: 'live',
          observedAt: t0 + 20_000,
          child: {
            handle: { idKind: 'task_id', id: 'cmd-1' },
            kind: 'command',
            residency: 'background',
            state: 'working',
            description: 'pnpm test',
            stoppable: true
          }
        }
      ],
      'codex'
    )

    // Lead stops at tLeadStop while subagent and shell still run: visible state remains working since t0.
    vi.setSystemTime(tLeadStop)
    server.ingestStructuredStatus(
      structuredSummary({ status: 'idle', statusStartedAt: tLeadStop, updatedAt: tLeadStop }),
      STRUCTURED_SUBJECT
    )
    expect(server.getStatusSnapshotForPane(STRUCTURED_PANE)[0]).toMatchObject({
      state: 'working',
      visibleStateStartedAt: t0
    })

    // Subagent ends at tMonitoring while summary.updatedAt stays frozen at tLeadStop -> monitoring begins at tMonitoring.
    vi.setSystemTime(tMonitoring)
    server.structuredChildWork.ingest(
      STRUCTURED_SUBJECT,
      [
        {
          type: 'ended',
          observedAt: tMonitoring,
          handle: { idKind: 'task_id', id: 'agent-1' },
          outcome: 'succeeded'
        }
      ],
      'codex'
    )
    server.ingestStructuredStatus(
      structuredSummary({ status: 'idle', statusStartedAt: tLeadStop, updatedAt: tLeadStop }),
      STRUCTURED_SUBJECT
    )
    expect(server.getStatusSnapshotForPane(STRUCTURED_PANE)[0]).toMatchObject({
      state: 'working',
      workingMode: 'monitoring',
      visibleStateStartedAt: tMonitoring
    })

    // Background command ends at tDone with frozen summary.updatedAt -> done begins at tDone, not tLeadStop.
    vi.setSystemTime(tDone)
    server.structuredChildWork.ingest(
      STRUCTURED_SUBJECT,
      [
        {
          type: 'ended',
          observedAt: tDone,
          handle: { idKind: 'task_id', id: 'cmd-1' },
          outcome: 'succeeded'
        }
      ],
      'codex'
    )
    server.ingestStructuredStatus(
      structuredSummary({ status: 'idle', statusStartedAt: tLeadStop, updatedAt: tLeadStop }),
      STRUCTURED_SUBJECT
    )
    expect(server.getStatusSnapshotForPane(STRUCTURED_PANE)[0]).toMatchObject({
      state: 'done',
      visibleStateStartedAt: tDone
    })

    // New lead turn while monitoring still uses exact statusStartedAt.
    vi.setSystemTime(tDone + 5_000)
    server.structuredChildWork.ingest(
      STRUCTURED_SUBJECT,
      [
        {
          type: 'live',
          observedAt: tDone + 5_000,
          child: {
            handle: { idKind: 'task_id', id: 'cmd-2' },
            kind: 'command',
            residency: 'background',
            state: 'working',
            description: 'pnpm dev',
            stoppable: true
          }
        }
      ],
      'codex'
    )
    server.ingestStructuredStatus(
      structuredSummary({ status: 'idle', statusStartedAt: tLeadStop, updatedAt: tLeadStop }),
      STRUCTURED_SUBJECT
    )
    vi.setSystemTime(tFollowUp + 3_000)
    server.ingestStructuredStatus(
      structuredSummary({
        status: 'working',
        statusStartedAt: tFollowUp,
        updatedAt: tFollowUp + 3_000
      }),
      STRUCTURED_SUBJECT
    )
    expect(server.getStatusSnapshotForPane(STRUCTURED_PANE)[0]).toMatchObject({
      state: 'working',
      visibleStateStartedAt: tFollowUp
    })
  })

  it('stamps visibleStateStartedAt on Claude working -> monitoring transitions while keeping stateStartedAt pinned', async () => {
    const t0 = BASE_TIME
    const t1 = BASE_TIME + 30_000
    const t2 = BASE_TIME + 90_000
    const t3 = BASE_TIME + 120_000

    await postHookEvent(
      server,
      buildBody(
        { hook_event_name: 'UserPromptSubmit', prompt: 'Run checks', session_id: 'claude-1' },
        { hookEventName: 'UserPromptSubmit' }
      )
    )
    vi.setSystemTime(t1)
    await postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: 'SubagentStart',
          agent_id: 'sub-1',
          agent_type: 'Explore',
          session_id: 'claude-1'
        },
        { hookEventName: 'SubagentStart' }
      )
    )
    await postHookEvent(
      server,
      buildBody({ hook_event_name: 'Stop', session_id: 'claude-1' }, { hookEventName: 'Stop' })
    )
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'working',
      stateStartedAt: t0,
      visibleStateStartedAt: t0
    })

    vi.setSystemTime(t2)
    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        env: 'production',
        source: 'claude',
        hookEventName: 'SubagentStop',
        payload: {
          state: 'working',
          workingMode: 'monitoring',
          prompt: 'Run checks',
          agentType: 'claude',
          backgroundCommands: ['pnpm test'],
          mainAgent: { state: 'done', stateStartedAt: t1, outcome: 'success' }
        }
      },
      null
    )
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'working',
      workingMode: 'monitoring',
      stateStartedAt: t0,
      visibleStateStartedAt: t2
    })

    vi.setSystemTime(t3)
    server.ingestRemote(
      {
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        env: 'production',
        source: 'claude',
        payload: {
          state: 'working',
          workingMode: 'monitoring',
          prompt: 'Run checks',
          agentType: 'claude',
          backgroundCommands: ['pnpm test'],
          mainAgent: { state: 'done', stateStartedAt: t1, outcome: 'success' }
        }
      },
      null
    )
    expect(server.getStatusSnapshotForPane(PANE)[0]?.visibleStateStartedAt).toBe(t2)
  })

  it('pins Antigravity across PreInvocation/held Stop and dates relayed remote rows on the local host clock', async () => {
    const t0 = BASE_TIME
    const t1 = BASE_TIME + 45_000
    const t2 = BASE_TIME + 90_000

    await postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: 'PreInvocation',
          conversation_id: '11111111-1111-4111-8111-111111111111',
          prompt: 'Investigate dock age'
        },
        { hookEventName: 'PreInvocation' }
      ),
      '/hook/antigravity'
    )
    vi.setSystemTime(t1)
    await postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: 'PreInvocation',
          conversation_id: '11111111-1111-4111-8111-111111111111',
          prompt: 'Investigate dock age'
        },
        { hookEventName: 'PreInvocation' }
      ),
      '/hook/antigravity'
    )
    vi.setSystemTime(t2)
    await postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: 'PreToolUse',
          conversation_id: '11111111-1111-4111-8111-111111111111',
          tool_name: 'invoke_subagent',
          tool_input: {}
        },
        { hookEventName: 'PreToolUse' }
      ),
      '/hook/antigravity'
    )
    await postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: 'Stop',
          conversation_id: '11111111-1111-4111-8111-111111111111',
          fully_idle: false
        },
        { hookEventName: 'Stop' }
      ),
      '/hook/antigravity'
    )
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'working',
      stateStartedAt: t0,
      turnStartedAt: t1,
      visibleStateStartedAt: t0
    })

    // Relayed row with skewed remote mainAgent clock stays on local host clock.
    const remotePane = 'tab-remote:22222222-2222-4222-8222-222222222222'
    server.beginRemoteRelaySession('ssh-conn-1')
    server.ingestRemote(
      {
        paneKey: remotePane,
        tabId: 'tab-remote',
        worktreeId: 'wt-1',
        env: 'production',
        source: 'codex',
        evidenceAgeMs: 15_000,
        payload: {
          state: 'working',
          prompt: 'Remote turn',
          agentType: 'codex',
          mainAgent: { state: 'working', stateStartedAt: t2 + 300_000 }
        }
      },
      'ssh-conn-1'
    )
    expect(server.getStatusSnapshotForPane(remotePane)[0]).toMatchObject({
      state: 'working',
      stateStartedAt: t2 - 15_000,
      visibleStateStartedAt: t2 - 15_000
    })
  })

  it('resets visibleStateStartedAt when a new Claude lead turn starts under child-held work while preserving it across same-turn events', async () => {
    const t0 = BASE_TIME
    const tStop = BASE_TIME + 30_000
    const tChildEvent = BASE_TIME + 45_000
    const tNewTurn = BASE_TIME + 90_000
    const tSameTurnTool = BASE_TIME + 120_000
    const tSameTurnRepeat = BASE_TIME + 150_000

    await postHookEvent(
      server,
      buildBody(
        { hook_event_name: 'UserPromptSubmit', prompt: 'Turn 1', session_id: 'claude-2' },
        { hookEventName: 'UserPromptSubmit' }
      )
    )
    vi.setSystemTime(tStop)
    await postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: 'SubagentStart',
          agent_id: 'sub-1',
          agent_type: 'Explore',
          session_id: 'claude-2'
        },
        { hookEventName: 'SubagentStart' }
      )
    )
    await postHookEvent(
      server,
      buildBody({ hook_event_name: 'Stop', session_id: 'claude-2' }, { hookEventName: 'Stop' })
    )
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'working',
      stateStartedAt: t0,
      turnStartedAt: t0,
      visibleStateStartedAt: t0
    })

    // Child work while lead stays done must not reset the visible clock.
    vi.setSystemTime(tChildEvent)
    await postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: 'SubagentStart',
          agent_id: 'sub-2',
          agent_type: 'Explore',
          session_id: 'claude-2'
        },
        { hookEventName: 'SubagentStart' }
      )
    )
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'working',
      stateStartedAt: t0,
      turnStartedAt: t0,
      visibleStateStartedAt: t0
    })

    // New live lead turn while subagents still run resets the visible clock to the new turn.
    vi.setSystemTime(tNewTurn)
    await postHookEvent(
      server,
      buildBody(
        { hook_event_name: 'UserPromptSubmit', prompt: 'Turn 2', session_id: 'claude-2' },
        { hookEventName: 'UserPromptSubmit' }
      )
    )
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'working',
      stateStartedAt: t0,
      turnStartedAt: tNewTurn,
      visibleStateStartedAt: tNewTurn
    })

    // Repeated events within Turn 2 must preserve visibleStateStartedAt.
    vi.setSystemTime(tSameTurnTool)
    await postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'Read',
          tool_input: { file_path: 'README.md' },
          session_id: 'claude-2'
        },
        { hookEventName: 'PreToolUse' }
      )
    )
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'working',
      stateStartedAt: t0,
      turnStartedAt: tNewTurn,
      visibleStateStartedAt: tNewTurn
    })

    vi.setSystemTime(tSameTurnRepeat)
    await postHookEvent(
      server,
      buildBody(
        { hook_event_name: 'UserPromptSubmit', prompt: 'Turn 2', session_id: 'claude-2' },
        { hookEventName: 'UserPromptSubmit' }
      )
    )
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'working',
      stateStartedAt: t0,
      visibleStateStartedAt: tNewTurn
    })
  })

  it('resets tmux visibleStateStartedAt on a new lead turn under child-held work while preserving same-turn events', async () => {
    const t0 = BASE_TIME
    const tStop = BASE_TIME + 30_000
    const tChildHold = BASE_TIME + 60_000
    const tNewTurn = BASE_TIME + 90_000
    const tSameTurnBusy = BASE_TIME + 120_000
    const tSameTurnPart = BASE_TIME + 150_000
    const tmux = { pane: '%1', socket: '/fixture/tmux' }
    const tty = { tty: 'pts/1', tpgid: 43, startTime: '1', stat: 'S' }
    server.setTmuxManagedPtyResolver(async () => ({
      pid: 42,
      incarnation: 'fixture',
      scope: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'wt-1',
        workspaceKind: 'git-worktree'
      }
    }))
    using _probe = vi.spyOn(tmuxProbe, 'probeTmuxHostAttachments').mockResolvedValue({
      clients: [{ pid: 43, pane: '%1' }],
      rows: [
        { ...tty, pid: 42, ppid: 1, command: 'sh' },
        { ...tty, pid: 43, ppid: 42, pgid: 43, command: 'tmux' }
      ]
    })

    const postTmux = (payload: Record<string, unknown>) => {
      const body = { ...buildBody(payload), tmux }
      return postHookEvent(server, body, '/hook/opencode2')
    }

    await postTmux({ hook_event_name: 'SessionBusy', sessionID: 'oc-1', root_state: 'working' })
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'working',
      mainAgent: { state: 'working' },
      stateStartedAt: t0,
      visibleStateStartedAt: t0
    })

    // Lead finishes while child work holds the aggregate state working.
    vi.setSystemTime(tStop)
    await postTmux({ hook_event_name: 'SessionBusy', sessionID: 'oc-1', root_state: 'done' })
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'working',
      mainAgent: { state: 'done' },
      stateStartedAt: t0,
      visibleStateStartedAt: t0
    })

    // Repeated child-held events while the lead remains done preserve the visible clock.
    vi.setSystemTime(tChildHold)
    await postTmux({ hook_event_name: 'SessionBusy', sessionID: 'oc-1', root_state: 'done' })
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'working',
      mainAgent: { state: 'done' },
      stateStartedAt: t0,
      visibleStateStartedAt: t0
    })

    // A new lead turn under child-held work resets visibleStateStartedAt to the new turn.
    vi.setSystemTime(tNewTurn)
    await postTmux({ hook_event_name: 'SessionBusy', sessionID: 'oc-1', root_state: 'working' })
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'working',
      mainAgent: { state: 'working' },
      stateStartedAt: t0,
      visibleStateStartedAt: tNewTurn
    })

    // Repeated events within the same active lead turn preserve visibleStateStartedAt.
    vi.setSystemTime(tSameTurnBusy)
    await postTmux({ hook_event_name: 'SessionBusy', sessionID: 'oc-1', root_state: 'working' })
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'working',
      mainAgent: { state: 'working' },
      stateStartedAt: t0,
      visibleStateStartedAt: tNewTurn
    })

    vi.setSystemTime(tSameTurnPart)
    await postTmux({
      hook_event_name: 'MessagePart',
      sessionID: 'oc-1',
      role: 'user',
      text: 'Follow up'
    })
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'working',
      stateStartedAt: t0,
      visibleStateStartedAt: tNewTurn
    })
  })

  it('anchors legacy hydrated monitoring rows on backgroundWait.since while falling back to stateStartedAt for non-monitoring or remote rows', async () => {
    const tRunStart = BASE_TIME - 180_000
    const tMonitoring = BASE_TIME - 60_000
    const tConfirm = BASE_TIME
    const tReversedStateStart = tMonitoring + 60_000
    const tReversedNewTurn = tMonitoring + 120_000
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-visible-state-legacy-'))

    try {
      const hookDir = join(userDataPath, 'agent-hooks')
      mkdirSync(hookDir, { recursive: true })
      writeFileSync(
        join(hookDir, 'last-status.json'),
        JSON.stringify({
          version: LAST_STATUS_FILE_VERSION,
          entries: {
            [PANE]: {
              paneKey: PANE,
              tabId: 'tab-1',
              worktreeId: 'wt-1',
              connectionId: null,
              source: 'claude',
              receivedAt: tMonitoring,
              stateStartedAt: tRunStart,
              payload: {
                state: 'working',
                workingMode: 'monitoring',
                prompt: 'Run checks',
                agentType: 'claude',
                backgroundCommands: ['pnpm test'],
                mainAgent: { state: 'done', stateStartedAt: tMonitoring, outcome: 'success' }
              }
            },
            [GOOD_PANE]: {
              paneKey: GOOD_PANE,
              tabId: 'tab-good',
              worktreeId: 'wt-1',
              connectionId: null,
              source: 'claude',
              receivedAt: tMonitoring,
              stateStartedAt: tRunStart,
              payload: {
                state: 'working',
                prompt: 'Active work',
                agentType: 'claude',
                mainAgent: { state: 'working', stateStartedAt: tRunStart }
              }
            },
            [FRESH_PANE]: {
              paneKey: FRESH_PANE,
              tabId: 'tab-fresh',
              worktreeId: 'wt-1',
              connectionId: 'ssh-conn-legacy',
              source: 'claude',
              receivedAt: tMonitoring,
              stateStartedAt: tRunStart,
              payload: {
                state: 'working',
                workingMode: 'monitoring',
                prompt: 'Remote checks',
                agentType: 'claude',
                backgroundCommands: ['pnpm test'],
                mainAgent: {
                  state: 'done',
                  stateStartedAt: tConfirm + 300_000,
                  outcome: 'success'
                }
              }
            },
            [OLD_PANE]: {
              paneKey: OLD_PANE,
              tabId: 'tab-old',
              worktreeId: 'wt-1',
              connectionId: null,
              source: 'claude',
              receivedAt: tReversedStateStart,
              stateStartedAt: tReversedStateStart,
              payload: {
                state: 'working',
                workingMode: 'monitoring',
                prompt: 'Legacy checks',
                agentType: 'claude',
                backgroundCommands: ['pnpm test'],
                mainAgent: {
                  state: 'done',
                  stateStartedAt: tMonitoring,
                  outcome: 'success'
                }
              }
            }
          }
        })
      )

      const hydratedServer = new AgentHookServer()
      await hydratedServer.start({ env: 'production', userDataPath })
      try {
        // Confirm hydration keeps mainAgent and backgroundCommands without visibleStateStartedAt.
        expect(hydratedServer.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
          state: 'working',
          workingMode: 'monitoring',
          backgroundCommands: ['pnpm test'],
          mainAgent: { state: 'done', stateStartedAt: tMonitoring, outcome: 'success' },
          stateStartedAt: tRunStart
        })
        expect(
          hydratedServer.getStatusSnapshotForPane(PANE)[0]?.visibleStateStartedAt
        ).toBeUndefined()

        // First same-state confirmation stores monitoring start for local monitoring rows.
        hydratedServer.ingestRemote(
          {
            paneKey: PANE,
            tabId: 'tab-1',
            worktreeId: 'wt-1',
            env: 'production',
            source: 'claude',
            payload: {
              state: 'working',
              workingMode: 'monitoring',
              prompt: 'Run checks',
              agentType: 'claude',
              backgroundCommands: ['pnpm test'],
              mainAgent: { state: 'done', stateStartedAt: tMonitoring, outcome: 'success' }
            }
          },
          null
        )
        expect(hydratedServer.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
          state: 'working',
          workingMode: 'monitoring',
          stateStartedAt: tRunStart,
          visibleStateStartedAt: tMonitoring
        })

        // Non-monitoring legacy rows keep the stateStartedAt fallback.
        hydratedServer.ingestRemote(
          {
            paneKey: GOOD_PANE,
            tabId: 'tab-good',
            worktreeId: 'wt-1',
            env: 'production',
            source: 'claude',
            payload: {
              state: 'working',
              prompt: 'Active work',
              agentType: 'claude',
              mainAgent: { state: 'working', stateStartedAt: tRunStart }
            }
          },
          null
        )
        expect(hydratedServer.getStatusSnapshotForPane(GOOD_PANE)[0]).toMatchObject({
          state: 'working',
          stateStartedAt: tRunStart,
          visibleStateStartedAt: tRunStart
        })

        // Remote legacy monitoring rows never adopt a skewed remote mainAgent clock.
        hydratedServer.beginRemoteRelaySession('ssh-conn-legacy')
        hydratedServer.ingestRemote(
          {
            paneKey: FRESH_PANE,
            tabId: 'tab-fresh',
            worktreeId: 'wt-1',
            env: 'production',
            source: 'claude',
            payload: {
              state: 'working',
              workingMode: 'monitoring',
              prompt: 'Remote checks',
              agentType: 'claude',
              backgroundCommands: ['pnpm test'],
              mainAgent: {
                state: 'done',
                stateStartedAt: tConfirm + 300_000,
                outcome: 'success'
              }
            }
          },
          'ssh-conn-legacy'
        )
        expect(hydratedServer.getStatusSnapshotForPane(FRESH_PANE)[0]).toMatchObject({
          state: 'working',
          workingMode: 'monitoring',
          stateStartedAt: tRunStart,
          visibleStateStartedAt: tRunStart
        })

        // Forced reset on a legacy child-held row with stateStartedAt > mainAgent.stateStartedAt advances to transitionAt, not the retained aggregate clock.
        vi.setSystemTime(tReversedNewTurn)
        await postHookEvent(
          hydratedServer,
          buildBody(
            { hook_event_name: 'UserPromptSubmit', prompt: 'Turn 2', session_id: 'claude-old' },
            { paneKey: OLD_PANE, tabId: 'tab-old', hookEventName: 'UserPromptSubmit' }
          )
        )
        expect(hydratedServer.getStatusSnapshotForPane(OLD_PANE)[0]).toMatchObject({
          state: 'working',
          stateStartedAt: tReversedStateStart,
          visibleStateStartedAt: tReversedNewTurn
        })

        // Backward-clock clamp still prevents forced resets from backdating behind legacy monitoring start.
        expect(
          resolveVisibleStateStartedAt({
            previous: {
              payload: {
                state: 'working',
                workingMode: 'monitoring',
                backgroundCommands: ['pnpm test'],
                mainAgent: { state: 'done', stateStartedAt: tMonitoring, outcome: 'success' }
              },
              stateStartedAt: tReversedStateStart,
              connectionId: null
            },
            next: {
              state: 'working',
              mainAgent: { state: 'working', stateStartedAt: tMonitoring - 10_000 }
            },
            stateStartedAt: tReversedStateStart,
            transitionAt: tMonitoring - 10_000,
            forceReset: true
          })
        ).toBe(tMonitoring)
      } finally {
        await hydratedServer.stop()
      }
    } finally {
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })
})
