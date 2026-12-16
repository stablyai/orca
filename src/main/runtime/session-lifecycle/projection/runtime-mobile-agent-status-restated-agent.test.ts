// A title-derived Done restating the shown turn end names that turn's agent, even after the hook
// row has aged past the freshness window and no longer names the pane's owner (#70636).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import {
  buildRuntimeMobileAgentStatus,
  type RuntimeMobileAgentStatusHost
} from './runtime-mobile-agent-status-builder'

const PANE_KEY = 'tab-1:leaf-1'
const NOW = 1_800_000_000_000
const ENDED_AT = NOW - AGENT_STATUS_STALE_AFTER_MS - 60_000

function stopRow(overrides: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload {
  return {
    state: 'done',
    prompt: 'build it',
    agentType: 'claude',
    lastAssistantMessage: 'Built it.',
    paneKey: PANE_KEY,
    connectionId: null,
    // A replayed end restamps receipt but keeps its original, now stale, evidence clock.
    receivedAt: NOW - 1_000,
    evidenceObservedAt: ENDED_AT,
    stateStartedAt: ENDED_AT,
    turnEndedAt: ENDED_AT,
    turnEndDisposition: 'identified',
    worktreeId: 'wt-1',
    tabId: 'tab-1',
    ...overrides
  }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the builder reads only these title and status fields.
const pty = {
  ptyId: 'pty-1',
  incarnationId: null,
  worktreeId: 'wt-1',
  title: '✳ Claude Code',
  titleUpdatedAt: NOW - 500,
  titleObservedAtEpochMs: NOW - 500,
  lastOscTitle: '✳ Claude Code',
  lastOscTitleAt: NOW - 500,
  lastOscTitleEpochMs: NOW - 500,
  lastAgentStatus: 'done',
  launchAgent: null,
  foregroundAgent: null
} as unknown as RuntimePtyWorktreeRecord

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the builder reads only these tab fields.
const tab = {
  type: 'terminal',
  id: 'tab-1::leaf-1',
  parentTabId: 'tab-1',
  leafId: 'leaf-1',
  title: 'Claude Code'
} as unknown as RuntimeMobileSessionTerminalTab

const host: RuntimeMobileAgentStatusHost = {
  getPaneKey: () => PANE_KEY,
  getLeaf: () => null,
  getTrackedTitle: () => null
}

function build(rows: AgentStatusIpcPayload[]) {
  const result = buildRuntimeMobileAgentStatus(pty, tab, 'handle-1', null, () => rows, host)
  return 'agentStatus' in result ? result.agentStatus : undefined
}

describe('a title-derived Done restating a stale hook turn end', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("names the restated turn's agent when its evidence is past the freshness window", () => {
    const status = build([stopRow()])
    expect(status).toMatchObject({ state: 'done', turnEndedAt: ENDED_AT, agentType: 'claude' })
  })

  it('names no agent the restated turn did not name', () => {
    const { agentType: _agentType, ...untyped } = stopRow()
    const status = build([untyped])
    expect(status?.turnEndedAt).toBe(ENDED_AT)
    expect(status?.agentType).toBeUndefined()
  })
})
