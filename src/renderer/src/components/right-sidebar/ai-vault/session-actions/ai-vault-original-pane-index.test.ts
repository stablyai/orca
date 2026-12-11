import { describe, expect, it } from 'vitest'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { OriginalPaneState } from './ai-vault-original-pane'
import { findResumableAiVaultSessionPane } from './ai-vault-original-pane-index'

const WORKTREE = 'repo::/worktree'
const TAB = 'tab-1'
const LEAF = '4d3f5a2e-0d39-4f18-9a3c-58a3f0d2b6a7'
const PANE = `${TAB}:${LEAF}`
const SESSION_ID = 'session-1'

function sessionFor(agent: AiVaultSession['agent'] = 'codex'): AiVaultSession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only agent, sessionId, executionHostId, and title.
  return {
    agent,
    sessionId: SESSION_ID,
    executionHostId: 'local',
    title: 'fix the parser'
  } as AiVaultSession
}

function liveEntry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    paneKey: PANE,
    state: 'done',
    prompt: '',
    stateStartedAt: 1,
    updatedAt: 2,
    stateHistory: [],
    agentType: 'codex',
    worktreeId: WORKTREE,
    tabId: TAB,
    providerSession: { key: 'session_id', id: SESSION_ID },
    ...overrides
  }
}

function sleepingRecord(
  overrides: Partial<SleepingAgentSessionRecord> = {}
): SleepingAgentSessionRecord {
  return {
    paneKey: PANE,
    tabId: TAB,
    worktreeId: WORKTREE,
    agent: 'codex',
    providerSession: { key: 'session_id', id: SESSION_ID },
    prompt: '',
    state: 'done',
    capturedAt: 10,
    updatedAt: 10,
    ...overrides
  }
}

function stateWith(args: {
  live?: AgentStatusEntry[]
  sleeping?: SleepingAgentSessionRecord[]
}): OriginalPaneState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the index reads only these five owner-state fields.
  return {
    agentStatusByPaneKey: acceptedAgentStatuses(
      (args.live ?? []).map((entry) => [entry.paneKey, entry])
    ),
    agentConversationsByPaneKey: {},
    sleepingAgentSessionsByPaneKey: Object.fromEntries(
      (args.sleeping ?? []).map((record) => [record.paneKey, record])
    ),
    tabsByWorktree: { [WORKTREE]: [{ id: TAB, worktreeId: WORKTREE }] },
    terminalLayoutsByTabId: {
      [TAB]: { root: { type: 'leaf', leafId: LEAF }, ptyIdsByLeafId: { [LEAF]: 1 } }
    }
  } as unknown as OriginalPaneState
}

describe('findResumableAiVaultSessionPane', () => {
  it('returns the pane running the exact provider session', () => {
    expect(
      findResumableAiVaultSessionPane(stateWith({ live: [liveEntry()] }), sessionFor())
    ).toEqual({
      paneKey: PANE,
      worktreeId: WORKTREE,
      tabId: TAB,
      leafId: LEAF
    })
  })

  it('ignores a prompt-only match', () => {
    const entry = liveEntry({
      prompt: 'fix the parser',
      providerSession: undefined
    })
    expect(findResumableAiVaultSessionPane(stateWith({ live: [entry] }), sessionFor())).toBeNull()
  })

  it('skips a finished sleep note but keeps one that resumes on focus', () => {
    expect(
      findResumableAiVaultSessionPane(stateWith({ sleeping: [sleepingRecord()] }), sessionFor())
    ).toBeNull()
    expect(
      findResumableAiVaultSessionPane(
        stateWith({ sleeping: [sleepingRecord({ origin: 'quit' })] }),
        sessionFor()
      )
    ).not.toBeNull()
    expect(
      findResumableAiVaultSessionPane(
        stateWith({
          sleeping: [sleepingRecord({ origin: 'worktree-sleep', restoreOnTabOpenOnly: true })]
        }),
        sessionFor()
      )
    ).not.toBeNull()
  })

  it('matches OpenCode 2 history to a pane that reports OpenCode', () => {
    const entry = liveEntry({ agentType: 'opencode' })
    expect(
      findResumableAiVaultSessionPane(stateWith({ live: [entry] }), sessionFor('opencode2'))
    ).not.toBeNull()
  })
})
