import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import {
  EMPTY_TAIL_LINE_RING,
  EMPTY_TRANSCRIPT_LINE_RING
} from '../../terminal/output/tail/terminal-line-ring'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import {
  resolveRuntimeHookLiveAgentRow,
  selectRuntimeHookAgentRowForPane
} from './runtime-mobile-agent-status-projection'
import { buildRuntimeMobileAgentStatus } from './runtime-mobile-agent-status-builder'
import { toAgentStatusIpcPayload } from '../../../agent-hooks/server/rows/status-ipc-payload'
import {
  selectFreshExplicitAgentStatusRow,
  type RestoredShellsReading
} from '../../workspaces/process-listing/runtime-hook-agent-row-selection'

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

it('publishes a turn held by a watched background shell as monitoring after hours without hooks', () => {
  const tab: RuntimeMobileSessionTerminalTab = {
    type: 'terminal',
    id: 'tab',
    title: '\u2733 Claude Code',
    parentTabId: 'tab',
    leafId: 'leaf',
    ptyId: 'pty-1',
    isActive: true
  }
  const built = buildRuntimeMobileAgentStatus(
    restingClaudeTitle,
    tab,
    null,
    null,
    () => [monitoring],
    {
      getPaneKey: () => 'tab:leaf',
      getLeaf: () => null,
      getTrackedTitle: () => null
    }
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

// After a restart the saved hold is unconfirmed and its shell watch is gone; Claude still sends no hook.
const restoredHold = hookRow({
  workingMode: 'monitoring',
  mainAgent: { state: 'done', stateStartedAt: now - 3 * hour },
  restoredUnconfirmed: true
})

function buildRestored(row: AgentStatusIpcPayload, reading: RestoredShellsReading) {
  const tab: RuntimeMobileSessionTerminalTab = {
    type: 'terminal',
    id: 'tab',
    title: '\u2733 Claude Code',
    parentTabId: 'tab',
    leafId: 'leaf',
    ptyId: 'pty-1',
    isActive: true
  }
  return buildRuntimeMobileAgentStatus(restingClaudeTitle, tab, null, null, () => [row], {
    getPaneKey: () => 'tab:leaf',
    getLeaf: () => null,
    getTrackedTitle: () => null,
    readBackgroundShells: () => reading
  }).agentStatus
}

function selectRestored(row: AgentStatusIpcPayload, reading: RestoredShellsReading) {
  return selectFreshExplicitAgentStatusRow({
    handles: [],
    paneKeys: ['tab:leaf'],
    hookRows: [row],
    readBackgroundShells: () => reading
  })
}

it('keeps a restored hold of any age while its screen lists the shells', () => {
  expect(selectRestored(restoredHold, { listedAt: now })).toBe(restoredHold)
  const shown = buildRestored(restoredHold, { listedAt: now })
  expect(shown?.workingMode).toBe('monitoring')
  expect(shown?.restoredUnconfirmed).toBeUndefined()
  expect(shown?.evidenceObservedAt).toBe(now)

  // Later output outdates the frame; the limit then runs from the last screen that listed the shells.
  const minute = 60_000
  expect(buildRestored(restoredHold, { listedAt: now - 30 * minute })?.workingMode).toBe(
    'monitoring'
  )
  expect(selectRestored(restoredHold, { listedAt: now - 31 * minute })).toBeNull()
})

it('never holds a restored row past the normal limit on a screen it could not read', () => {
  expect(selectRestored(restoredHold, { listedAt: null })).toBeNull()
  expect(buildRestored(restoredHold, { listedAt: null })?.workingMode).toBeUndefined()

  const recent = { ...restoredHold, receivedAt: now - 60_000 }
  expect(selectRestored(recent, { listedAt: null })).toBe(recent)
  const shown = buildRestored(recent, { listedAt: null })
  expect(shown?.workingMode).toBe('monitoring')
  expect(shown?.evidenceObservedAt).toBe(now - 60_000)
})

it('drops a restored hold once its screen shows no shells', () => {
  const recent = { ...restoredHold, receivedAt: now - 60_000 }
  expect(selectRestored(recent, 'gone')).toBeNull()
  expect(buildRestored(recent, 'gone')?.workingMode).toBeUndefined()
})
