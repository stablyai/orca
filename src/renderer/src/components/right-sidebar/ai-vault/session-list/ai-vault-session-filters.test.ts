// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type {
  AiVaultAgent,
  AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { useAiVaultPanelSessions, type AiVaultPanelListMode } from './ai-vault-session-filters'
import { groupAiVaultSessions } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import { buildAiVaultSessionWorktreeMap } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'

function session(id: string, agent: AiVaultAgent, messageCount: number): AiVaultSession {
  return {
    id,
    executionHostId: 'local',
    agent,
    sessionId: id,
    title: '',
    cwd: '/repo',
    branch: null,
    model: null,
    filePath: `/sessions/${id}`,
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-12-01T00:00:00.000Z',
    messageCount,
    totalTokens: 0,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: '',
    subagent: null
  }
}

it('keeps shared-folder owners separate without assigning ambiguous or stale sessions', () => {
  const row = (id: string, workspaceId?: string): AiVaultSession => ({
    ...session(id, 'claude', 1),
    structuredSession: workspaceId ? { sessionId: id, workspaceId } : undefined
  })
  const a = { id: 'folder:a', repoId: 'repo', displayName: 'Task', path: '/repo' }
  const rows: AiVaultSession[] = [
    row('first', a.id),
    row('second', 'folder:b'),
    row('cli'),
    { ...row('remote', a.id), executionHostId: 'ssh:dev' },
    { ...row('git'), cwd: '/repo/nested/src' },
    { ...row('deleted', 'folder:gone'), cwd: '/repo/nested' },
    row('older', a.id)
  ]
  const sessionWorktreeById = buildAiVaultSessionWorktreeMap({
    sessions: rows,
    repos: [],
    worktrees: [
      a,
      { ...a, id: 'folder:b', path: '/repo/' },
      { ...a, hostId: 'ssh:dev' },
      { ...a, id: 'repo::/repo/nested', path: '/repo/nested' }
    ]
  })
  const groups = groupAiVaultSessions(rows, 'workspace', { sessionWorktreeById })
  expect(groups.map((group) => group.sessions.map((s) => s.id))).toEqual([
    ['first', 'older'],
    ['second'],
    ['cli', 'deleted'],
    ['remote'],
    ['git']
  ])
  expect(sessionWorktreeById.get('cli')?.worktreeId).toBe(a.id)
})

it('leaves a CLI session unassigned when another workspace reuses its directory', () => {
  const cli = session('cli', 'claude', 1)
  const current = { id: 'folder:b', repoId: 'repo', path: '/repo', displayName: 'Current' }
  const sessionWorktreeById = buildAiVaultSessionWorktreeMap({
    sessions: [cli],
    repos: [],
    worktrees: [
      { ...current, id: 'repo::/new', path: '/new', priorWorktreeIds: ['repo::/repo'] },
      current
    ]
  })
  expect(groupAiVaultSessions([cli], 'workspace', { sessionWorktreeById })[0]?.key).toBe(
    'workspace:unassigned'
  )
  expect(sessionWorktreeById.get(cli.id)?.worktreeId).toBe('folder:b')
})

// An older index can report no turns for a conversation whose preview shows one.
const previewOnly: AiVaultSession = {
  ...session('preview-only', 'claude', 0),
  previewMessages: [{ role: 'user', text: 'hi', timestamp: null }]
}

// A 'Not saved' row whose queued prompt can still be recovered.
const recoverable: AiVaultSession = {
  ...session('recoverable', 'claude', 0),
  queuedMessageCount: 1
}

// The blank session OpenCode 2 saves on /clear (#54545), and an empty row of another agent.
const sessions = [
  session('conversation', 'opencode2', 4),
  session('cleared', 'opencode2', 0),
  session('claude-empty', 'claude', 0),
  previewOnly,
  recoverable
]

const textEvidence = { snippet: 'hi', role: 'user' as const, timestamp: null }

function listedIds(
  rows: readonly AiVaultSession[],
  mode: AiVaultPanelListMode,
  alwaysHideEmptySessions: boolean,
  searchHits?: ReadonlyMap<string, { evidence: typeof textEvidence | null }>
): string[] {
  const { result } = renderHook(() =>
    useAiVaultPanelSessions(rows, mode, 'agent', {
      query: '',
      agents: ['opencode2', 'claude'],
      scope: 'all',
      sort: 'updated',
      activeWorktreePaths: [],
      hideEmptySessions: false,
      alwaysHideEmptySessions,
      searchHits
    })
  )
  return result.current.filteredSessions.map((row) => row.id)
}

describe('useAiVaultPanelSessions alwaysHideEmptySessions', () => {
  it('drops only truly empty rows and empty hits without a text match, leaving the sidebar unchanged', () => {
    expect(listedIds(sessions, 'browse', true)).toEqual([
      'conversation',
      'preview-only',
      'recoverable'
    ])

    const hitRows = sessions.filter((row) => row !== recoverable)
    const hits = new Map<string, { evidence: typeof textEvidence | null }>(
      hitRows.map((row) => [row.id, { evidence: null }])
    )
    hits.set('claude-empty', { evidence: textEvidence })
    expect(listedIds(hitRows, 'search-hits', true, hits)).toEqual([
      'conversation',
      'claude-empty',
      'preview-only'
    ])

    const allIds = sessions.map((row) => row.id)
    expect(listedIds(sessions, 'browse', false)).toEqual(allIds)
    expect(listedIds(sessions, 'search-hits', false, hits)).toEqual(allIds)
  })
})
