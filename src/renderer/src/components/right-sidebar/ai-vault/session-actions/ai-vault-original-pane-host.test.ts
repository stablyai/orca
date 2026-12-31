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

/** One live Claude pane in a worktree the given hosts publish. */
function stateWithPaneOn(
  hostIds: readonly string[],
  runtimeEnvironments: OriginalPaneState['runtimeEnvironments'] = []
): OriginalPaneState {
  const worktrees = hostIds.map((hostId) => ({ id: worktreeId, repoId: 'repo-1', hostId }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookups read only these fields.
  return {
    repos: [],
    worktreesByRepo: { 'repo-1': worktrees },
    detectedWorktreesByRepo: worktrees.length > 1 ? { 'repo-1': { worktrees } } : {},
    folderWorkspaces: [],
    projectGroups: [],
    settings: null,
    runtimeEnvironments,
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
}

function lookUp(state: OriginalPaneState, executionHostId: string) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookups read only these fields.
  const session = {
    agent: 'claude',
    sessionId: 'session-1',
    executionHostId,
    title: '',
    previewMessages: []
  } as unknown as AiVaultSession
  const index = buildAiVaultOriginalPaneIndex(state)
  return {
    pane: findOriginalAiVaultSessionPane(state, session)?.worktreeId ?? null,
    indexedPane: findOriginalAiVaultSessionPaneInIndex(index, session)?.worktreeId ?? null,
    owner: findAiVaultSessionPaneOwnerWorkspaceIdInIndex(index, session),
    live: findAiVaultSessionLiveStateInIndex(index, session)
  }
}

const MATCHED = { pane: worktreeId, indexedPane: worktreeId, owner: worktreeId, live: 'working' }
const UNMATCHED = { pane: null, indexedPane: null, owner: null, live: null }

describe('AI Vault original pane across hosts', () => {
  it('matches a pane only to the session row of its own host', () => {
    const state = stateWithPaneOn(['runtime:env-a'], [{ id: 'env-a' }, { id: 'env-b' }])
    expect(lookUp(state, 'runtime:env-a')).toEqual(MATCHED)
    expect(lookUp(state, 'local')).toEqual(UNMATCHED)
    expect(lookUp(state, 'runtime:env-b')).toEqual(UNMATCHED)
  })

  it('keeps a pane whose host is unknown or claimed by two hosts', () => {
    expect(lookUp(stateWithPaneOn([]), 'runtime:env-a')).toEqual(MATCHED)
    const claimedTwice = stateWithPaneOn(['runtime:env-a', 'runtime:env-b'])
    expect(lookUp(claimedTwice, 'runtime:env-a')).toEqual(MATCHED)
    const otherCopySelected: OriginalPaneState = {
      ...claimedTwice,
      activeWorktreeId: worktreeId,
      activeWorkspaceExecutionHostId: 'runtime:env-b'
    }
    expect(lookUp(otherCopySelected, 'runtime:env-a')).toEqual(MATCHED)
  })

  // Losing the match here would offer to resume a conversation that is already running.
  it('keeps a pane whose transcript is also listed under the other id of its machine', () => {
    const environments = [
      { id: 'wsl', orcadDeployment: { kind: 'wsl' as const } },
      { id: 'box', orcadDeployment: { sshTargetId: 'dev-box' } }
    ]
    expect(lookUp(stateWithPaneOn(['runtime:wsl'], environments), 'local')).toEqual(MATCHED)
    expect(lookUp(stateWithPaneOn(['local'], environments), 'runtime:wsl')).toEqual(MATCHED)
    expect(lookUp(stateWithPaneOn(['ssh:dev-box'], environments), 'runtime:box')).toEqual(MATCHED)
    expect(lookUp(stateWithPaneOn(['ssh:dev-box'], environments), 'runtime:wsl')).toEqual(UNMATCHED)
    expect(lookUp(stateWithPaneOn(['ssh:dev-box'], environments), 'local')).toEqual(UNMATCHED)
  })
})
