import { describe, expect, it } from 'vitest'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { OriginalPaneState } from './ai-vault-original-pane'
import {
  buildAiVaultOriginalPaneIndex,
  findOriginalAiVaultSessionPaneInIndex,
  findResumableAiVaultSessionPaneCandidateInIndex,
  findResumableAiVaultSessionPaneInIndex,
  listResumableAiVaultSessionPaneCandidatesInIndex
} from './ai-vault-original-pane-index'

const WORKTREE = 'repo::/worktree'
const TAB = 'tab-1'
const LEAF = '4d3f5a2e-0d39-4f18-9a3c-58a3f0d2b6a7'
const PANE = `${TAB}:${LEAF}`
const TAB2 = 'tab-2'
const LEAF2 = '9b2a7c1d-6f4e-4a3b-8c5d-1e2f3a4b5c6d'
const PANE2 = `${TAB2}:${LEAF2}`
const SESSION_ID = 'session-1'

function sessionFor(agent: AiVaultSession['agent'] = 'codex'): AiVaultSession {
  return {
    id: 'row-1',
    executionHostId: 'local',
    agent,
    sessionId: SESSION_ID,
    title: 'fix the parser',
    cwd: '/worktree',
    branch: null,
    model: null,
    filePath: '/sessions/session-1.jsonl',
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-12-11T00:00:00.000Z',
    messageCount: 2,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: `${agent} resume ${SESSION_ID}`,
    subagent: null
  }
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
  tabExecutionHostId?: ExecutionHostId
  panes?: { tabId: string; leafId: string }[]
}): OriginalPaneState {
  const panes = args.panes ?? [{ tabId: TAB, leafId: LEAF }]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only these owner-state fields.
  return {
    agentStatusByPaneKey: acceptedAgentStatuses(
      (args.live ?? []).map((entry) => [entry.paneKey, entry])
    ),
    agentConversationsByPaneKey: {},
    sleepingAgentSessionsByPaneKey: Object.fromEntries(
      (args.sleeping ?? []).map((record) => [record.paneKey, record])
    ),
    tabsByWorktree: {
      [WORKTREE]: panes.map((pane) => ({ id: pane.tabId, worktreeId: WORKTREE }))
    },
    unifiedTabsByWorktree: {
      [WORKTREE]: panes.map((pane) => ({
        id: pane.tabId,
        worktreeId: WORKTREE,
        executionHostId: args.tabExecutionHostId ?? 'local'
      }))
    },
    terminalLayoutsByTabId: Object.fromEntries(
      panes.map((pane) => [
        pane.tabId,
        { root: { type: 'leaf', leafId: pane.leafId }, ptyIdsByLeafId: { [pane.leafId]: 1 } }
      ])
    )
  } as unknown as OriginalPaneState
}

function findResumable(state: OriginalPaneState, session: AiVaultSession) {
  return findResumableAiVaultSessionPaneInIndex(buildAiVaultOriginalPaneIndex(state), session)
}

function findResumableCandidate(state: OriginalPaneState, session: AiVaultSession) {
  return findResumableAiVaultSessionPaneCandidateInIndex(
    buildAiVaultOriginalPaneIndex(state),
    session
  )
}

describe('findResumableAiVaultSessionPaneInIndex', () => {
  it('returns the pane running the exact provider session', () => {
    const state = stateWith({ live: [liveEntry()] })
    expect(findResumable(state, sessionFor())).toEqual({
      paneKey: PANE,
      worktreeId: WORKTREE,
      tabId: TAB,
      leafId: LEAF
    })
    expect(findResumableCandidate(state, sessionFor())?.liveEntry?.paneKey).toBe(PANE)
  })

  it('reports a waking sleep record as the source, not a live row', () => {
    const state = stateWith({ sleeping: [sleepingRecord({ origin: 'quit' })] })
    const candidate = findResumableCandidate(state, sessionFor())
    expect(candidate?.target.paneKey).toBe(PANE)
    expect(candidate?.liveEntry).toBeNull()
  })

  it('lists every matching pane so a dead first row cannot hide a live second', () => {
    const state = stateWith({
      live: [
        liveEntry({ paneKey: PANE, tabId: TAB }),
        liveEntry({ paneKey: PANE2, tabId: TAB2, terminalHandle: 'term-2' })
      ],
      panes: [
        { tabId: TAB, leafId: LEAF },
        { tabId: TAB2, leafId: LEAF2 }
      ]
    })
    const candidates = listResumableAiVaultSessionPaneCandidatesInIndex(
      buildAiVaultOriginalPaneIndex(state),
      sessionFor()
    )
    expect(candidates.map((candidate) => candidate.target.paneKey)).toEqual([PANE, PANE2])
    expect(candidates.every((candidate) => candidate.liveEntry)).toBe(true)
  })

  it('ignores a prompt-only match', () => {
    const entry = liveEntry({
      prompt: 'fix the parser',
      providerSession: undefined
    })
    const state = stateWith({ live: [entry] })
    expect(findResumable(state, sessionFor())).toBeNull()
    // Jump to Original Pane still accepts the prompt guess, so the null comes from the stricter rule.
    expect(
      findOriginalAiVaultSessionPaneInIndex(buildAiVaultOriginalPaneIndex(state), sessionFor())
    ).not.toBeNull()
  })

  it('skips a finished sleep note but keeps one that resumes on focus', () => {
    const finished = stateWith({ sleeping: [sleepingRecord()] })
    expect(findResumable(finished, sessionFor())).toBeNull()
    expect(
      findOriginalAiVaultSessionPaneInIndex(buildAiVaultOriginalPaneIndex(finished), sessionFor())
    ).not.toBeNull()
    expect(
      findResumable(stateWith({ sleeping: [sleepingRecord({ origin: 'quit' })] }), sessionFor())
    ).not.toBeNull()
    expect(
      findResumable(
        stateWith({
          sleeping: [sleepingRecord({ origin: 'worktree-sleep', restoreOnTabOpenOnly: true })]
        }),
        sessionFor()
      )
    ).not.toBeNull()
  })

  it('ignores a retired live status but still jumps to its shell', () => {
    const state = stateWith({ live: [liveEntry({ resumeRetired: true })] })
    expect(findResumable(state, sessionFor())).toBeNull()
    expect(
      findOriginalAiVaultSessionPaneInIndex(buildAiVaultOriginalPaneIndex(state), sessionFor())
    ).not.toBeNull()
  })

  it('ignores a sleeping live status and lets the sleep record decide', () => {
    const live = liveEntry({ paneSleep: { ptyId: 'pty-1' } })
    const state = stateWith({ live: [live] })
    expect(findResumable(state, sessionFor())).toBeNull()
    expect(
      findOriginalAiVaultSessionPaneInIndex(buildAiVaultOriginalPaneIndex(state), sessionFor())
    ).not.toBeNull()
    expect(
      findResumable(
        stateWith({ live: [live], sleeping: [sleepingRecord({ origin: 'quit' })] }),
        sessionFor()
      )
    ).not.toBeNull()
  })

  it('does not treat an unfinished live checkpoint as a wakeable pane', () => {
    const state = stateWith({ sleeping: [sleepingRecord({ origin: 'live', state: 'working' })] })
    expect(findResumable(state, sessionFor())).toBeNull()
  })

  it('matches a remote pane by its tab stamp, not an ambiguous workspace owner', () => {
    const state = stateWith({ live: [liveEntry()], tabExecutionHostId: 'ssh:box' })
    const remoteSession = { ...sessionFor(), executionHostId: 'ssh:box' as const }
    expect(findResumable(state, remoteSession)).not.toBeNull()
    expect(findResumable(state, sessionFor())).toBeNull()
    expect(
      findOriginalAiVaultSessionPaneInIndex(buildAiVaultOriginalPaneIndex(state), sessionFor())
    ).toBeNull()
  })

  it('resolves the same OpenCode pane for OpenCode 2 history in Jump and Resume', () => {
    const index = buildAiVaultOriginalPaneIndex(
      stateWith({ live: [liveEntry({ agentType: 'opencode' })] })
    )
    const session = sessionFor('opencode2')
    const resumeTarget = findResumableAiVaultSessionPaneInIndex(index, session)
    expect(resumeTarget).toEqual({ paneKey: PANE, worktreeId: WORKTREE, tabId: TAB, leafId: LEAF })
    expect(findOriginalAiVaultSessionPaneInIndex(index, session)).toEqual(resumeTarget)
  })
})
