import { describe, expect, it } from 'vitest'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { findOriginalAiVaultSessionPane, type OriginalPaneState } from './ai-vault-original-pane'
import {
  buildAiVaultOriginalPaneIndex,
  findAiVaultSessionLiveStateInIndex,
  findAiVaultSessionPaneOwnerWorkspaceIdInIndex,
  findOriginalAiVaultSessionPaneInIndex
} from './ai-vault-original-pane-index'

const LEAF = '11111111-1111-4111-8111-111111111111'
const paneKey = `tab-1:${LEAF}`
const worktreeId = 'repo-1::/src/web-app'

// One live Claude pane in a worktree of an SSH repo.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookups read only these fields.
const state = {
  repos: [{ id: 'repo-1', path: '/src/web-app', connectionId: 'dev-box' }],
  worktreesByRepo: {
    'repo-1': [{ id: worktreeId, repoId: 'repo-1', path: '/src/web-app', hostId: 'ssh:dev-box' }]
  },
  detectedWorktreesByRepo: {},
  folderWorkspaces: [],
  projectGroups: [],
  settings: null,
  tabsByWorktree: { [worktreeId]: [{ id: 'tab-1' }] },
  terminalLayoutsByTabId: { 'tab-1': { root: { type: 'leaf', leafId: LEAF } } },
  agentStatusByPaneKey: new Map([
    [
      paneKey,
      {
        paneKey,
        worktreeId,
        agentType: 'claude',
        state: 'working',
        providerSession: { key: 'session_id', id: 'session-1' }
      }
    ]
  ]),
  agentConversationsByPaneKey: {},
  sleepingAgentSessionsByPaneKey: {}
} as unknown as OriginalPaneState

function session(executionHostId: string): AiVaultSession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookups read only these fields.
  return {
    agent: 'claude',
    sessionId: 'session-1',
    executionHostId,
    title: '',
    previewMessages: []
  } as unknown as AiVaultSession
}

describe('AI Vault original pane across hosts', () => {
  it('gives a session row of another host no pane, owner or live state', () => {
    const index = buildAiVaultOriginalPaneIndex(state)
    for (const other of [session('local'), session('ssh:other-box')]) {
      expect(findOriginalAiVaultSessionPane(state, other)).toBeNull()
      expect(findOriginalAiVaultSessionPaneInIndex(index, other)).toBeNull()
      expect(findAiVaultSessionPaneOwnerWorkspaceIdInIndex(index, other)).toBeNull()
      expect(findAiVaultSessionLiveStateInIndex(index, other)).toBeNull()
    }
  })

  it('keeps them for the session row of the pane’s own host', () => {
    const index = buildAiVaultOriginalPaneIndex(state)
    const own = session('ssh:dev-box')
    expect(findOriginalAiVaultSessionPane(state, own)?.worktreeId).toBe(worktreeId)
    expect(findOriginalAiVaultSessionPaneInIndex(index, own)?.worktreeId).toBe(worktreeId)
    expect(findAiVaultSessionPaneOwnerWorkspaceIdInIndex(index, own)).toBe(worktreeId)
    expect(findAiVaultSessionLiveStateInIndex(index, own)).toBe('working')
  })
})
