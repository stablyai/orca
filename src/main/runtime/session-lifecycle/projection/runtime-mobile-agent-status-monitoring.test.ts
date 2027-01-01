import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import {
  EMPTY_TAIL_LINE_RING,
  EMPTY_TRANSCRIPT_LINE_RING
} from '../../terminal/output/tail/terminal-line-ring'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import {
  renewRuntimeMobileAgentStatusFromPtyTitle,
  resolveRuntimeHookLiveAgentRow,
  selectRuntimeHookAgentRowForPane
} from './runtime-mobile-agent-status-projection'
import { buildRuntimeMobileAgentStatus } from './runtime-mobile-agent-status-builder'
import { toAgentStatusIpcPayload } from '../../../agent-hooks/server/rows/status-ipc-payload'

const now = 1_800_000_000_000
const hour = 60 * 60 * 1000

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
})

afterEach(() => {
  vi.useRealTimers()
})

function hookRow(overrides: Partial<AgentStatusIpcPayload>): AgentStatusIpcPayload {
  return {
    paneKey: 'tab:leaf',
    connectionId: null,
    agentType: 'claude',
    state: 'working',
    prompt: '',
    receivedAt: now - 3 * hour,
    stateStartedAt: now - 3 * hour,
    ...overrides
  }
}

// Claude's title after the turn ended: at rest, drawn after the last hook.
const restingClaudeTitle: RuntimePtyWorktreeRecord = {
  ptyId: 'pty-1',
  incarnationId: 'inc-1',
  worktreeId: 'repo::/wt',
  connectionId: null,
  runtimeSessionOwned: false,
  isWsl: null,
  wslDistro: null,
  launchConfig: null,
  launchToken: null,
  launchIncarnationId: null,
  launchAgent: 'claude',
  launchCommandAgent: null,
  agentSessionOwners: [],
  foregroundAgent: null,
  connected: true,
  disconnectedAt: null,
  lastExitCode: null,
  lastExitCause: null,
  lastAgentStatus: 'idle',
  lastAgentStatusObservedLive: true,
  lastAgentStatusStartedAtEpochMs: now - 2 * hour,
  lastAgentStatusRichInvalidatedAtEpochMs: null,
  lastOscTitle: '✳ Claude Code',
  lastOscTitleAt: 1,
  lastOscTitleEpochMs: now - 2 * hour,
  managementTitle: null,
  managementTitleAt: null,
  controllerTitle: null,
  title: null,
  titleUpdatedAt: null,
  lastOutputAt: now - 2 * hour,
  tailBuffer: EMPTY_TAIL_LINE_RING,
  tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
  tailTranscriptChars: 0,
  tailPartialLine: '',
  tailPendingAnsi: '',
  tailRedrawCursor: null,
  tailTruncated: false,
  tailLinesTotal: 0,
  tailCutLineNumbers: [],
  tailPreview: '',
  waitBlockedAt: null
}

const monitoring = hookRow({
  workingMode: 'monitoring',
  mainAgent: { state: 'done', shellEndWatched: true, stateStartedAt: now - 3 * hour }
})

it('keeps a turn held by a watched background shell live after hours without hooks', () => {
  const { live } = selectRuntimeHookAgentRowForPane([monitoring])
  const shown = resolveRuntimeHookLiveAgentRow(live, restingClaudeTitle, false)
  expect(shown?.payload.state).toBe('working')
  expect(shown?.payload.workingMode).toBe('monitoring')
})

it.each<[string, Partial<AgentStatusIpcPayload>]>([
  ['another agent', { agentType: 'antigravity' }],
  ['work nothing watches', { mainAgent: { state: 'done', stateStartedAt: now - 3 * hour } }],
  ['a restored row', { restoredUnconfirmed: true }]
])('still bounds a silent monitoring row of %s', (_case, overrides) => {
  const { live } = selectRuntimeHookAgentRowForPane([{ ...monitoring, ...overrides }])
  expect(live).toBeNull()
})

it('does not hand a replaced process the monitoring row of the one before it', () => {
  const { live } = selectRuntimeHookAgentRowForPane([monitoring])
  const replaced = { ...restingClaudeTitle, providerGenerationResetAtEpochMs: now - hour }
  expect(resolveRuntimeHookLiveAgentRow(live, replaced, false)).toBeNull()
})

it('still lets a silent foreground turn fall back to the title', () => {
  const { live } = selectRuntimeHookAgentRowForPane([hookRow({})])
  expect(resolveRuntimeHookLiveAgentRow(live, restingClaudeTitle, false)).toBeNull()
})

const claudeTab: RuntimeMobileSessionTerminalTab = {
  type: 'terminal',
  id: 'tab',
  title: '\u2733 Claude Code',
  parentTabId: 'tab',
  leafId: 'leaf',
  ptyId: 'pty-1',
  isActive: true
}

const claudePaneHost = {
  getPaneKey: () => 'tab:leaf',
  getLeaf: () => null,
  getTrackedTitle: () => null
}

it.each([
  ['a direct title change', now - 59_000, now - 2_000],
  ['a change through a title without a status', null, null]
])(
  'stamps a child-held hook row after a title-only working frame: %s (#49963)',
  (_case, invalidatedByWorking, invalidatedByIdle) => {
    const row = hookRow({
      receivedAt: now - 60_000,
      stateStartedAt: now - 60_000,
      subagents: [
        {
          id: 'background-worker',
          agentType: 'claude',
          description: 'background task',
          state: 'working',
          startedAt: now - 90_000
        }
      ]
    })
    const publish = (pty: RuntimePtyWorktreeRecord) =>
      buildRuntimeMobileAgentStatus(pty, claudeTab, null, null, () => [row], claudePaneHost)
        .agentStatus

    const working = publish({
      ...restingClaudeTitle,
      lastAgentStatus: 'working',
      lastOscTitle: '⠋ Claude Code',
      lastOscTitleEpochMs: now - 50_000,
      lastAgentStatusStartedAtEpochMs: now - 59_000,
      lastAgentStatusRichInvalidatedAtEpochMs: invalidatedByWorking
    })
    expect(working).toMatchObject({ state: 'working', updatedAt: now - 50_000 })
    expect(working?.subagents).toBeUndefined()

    const restored = publish({
      ...restingClaudeTitle,
      // Repainted since the title went idle.
      lastOscTitleEpochMs: now - 1_000,
      lastAgentStatusStartedAtEpochMs: now - 2_000,
      lastAgentStatusRichInvalidatedAtEpochMs: invalidatedByIdle
    })
    expect(restored).toMatchObject({
      state: 'working',
      subagents: row.subagents,
      updatedAt: now - 2_000,
      evidenceObservedAt: row.receivedAt
    })
  }
)

it('keeps the time of a running Codex row under an idle title, so it cannot outrank a newer Done', () => {
  const row = hookRow({
    agentType: 'codex',
    mainAgent: { state: 'working', stateStartedAt: now - 60_000 },
    receivedAt: now - 60_000,
    stateStartedAt: now - 60_000
  })
  const status = { ...row, updatedAt: row.receivedAt, stateHistory: [] }
  const idleTitle: RuntimePtyWorktreeRecord = {
    ...restingClaudeTitle,
    launchAgent: 'codex',
    lastOscTitle: 'Codex',
    lastOscTitleEpochMs: now - 2_000,
    lastAgentStatusStartedAtEpochMs: now - 2_000,
    lastAgentStatusRichInvalidatedAtEpochMs: now - 2_000
  }

  expect(renewRuntimeMobileAgentStatusFromPtyTitle(status, idleTitle)).toMatchObject({
    state: 'working',
    updatedAt: row.receivedAt
  })
})

it('publishes a turn held by a watched background shell as monitoring after hours without hooks', () => {
  const built = buildRuntimeMobileAgentStatus(
    restingClaudeTitle,
    claudeTab,
    null,
    null,
    () => [monitoring],
    claudePaneHost
  )
  expect(built.agentStatus?.state).toBe('working')
  expect(built.agentStatus?.workingMode).toBe('monitoring')
})

it('gives an aged monitoring row no live agent identity', () => {
  const lookup = selectRuntimeHookAgentRowForPane([monitoring])
  expect(lookup.agentIsLive).toBe(false)
  expect(lookup.agentType).toBeNull()
})

it('names no agent from the resume-only row kept after Pi ended, but keeps its resume session', () => {
  const resumeOnly = (agentPresence: { agent: 'pi'; ended?: true }) =>
    toAgentStatusIpcPayload({
      paneKey: 'tab:leaf',
      connectionId: null,
      receivedAt: now - 60_000,
      stateStartedAt: now - 60_000,
      providerSession: { key: 'session_id', id: 'session-a' },
      providerSessionOnly: true,
      agentPresence,
      payload: { state: 'done', prompt: '', agentType: 'pi' }
    })
  const lookup = selectRuntimeHookAgentRowForPane([resumeOnly({ agent: 'pi', ended: true })])
  expect(lookup.agentType).toBeNull()
  expect(lookup.providerSession).toEqual({ key: 'session_id', id: 'session-a' })
  // While Pi still runs, the same resume-only row is its identity (#10814).
  expect(selectRuntimeHookAgentRowForPane([resumeOnly({ agent: 'pi' })]).agentType).toBe('pi')
})
