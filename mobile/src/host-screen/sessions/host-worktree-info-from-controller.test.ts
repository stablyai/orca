import { describe, expect, it } from 'vitest'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { NO_WORKTREE_HOST_CONTEXT } from '../../worktree/row-presentation/worktree-host-context-labels'
import { buildHostWorktreeInfoFromController } from './host-worktree-info-from-controller'

const baseWorktree = (overrides: Partial<Worktree> = {}): Worktree => ({
  worktreeId: 'repo1::/tmp/wt',
  repoId: 'repo1',
  repo: 'doop',
  branch: 'refs/heads/main',
  path: '/tmp/wt',
  displayName: 'main',
  isMainWorktree: true,
  isBare: false,
  isPinned: false,
  isActive: true,
  liveTerminalCount: 1,
  agents: [
    {
      paneKey: 'pane-1',
      agentType: 'claude',
      state: 'working',
      stateStartedAt: 100,
      lastMessageAt: 200,
      prompt: 'Fix tests',
      lastAssistantMessage: 'Running vitest'
    } as NonNullable<Worktree['agents']>[number]
  ],
  ...overrides
})

describe('buildHostWorktreeInfoFromController', () => {
  it('maps live worktrees, skips archived rows, and keeps unread ids', () => {
    const info = buildHostWorktreeInfoFromController({
      hostId: 'mac-1',
      worktrees: [
        baseWorktree({ unread: true }),
        baseWorktree({ worktreeId: 'archived::/a', isArchived: true })
      ],
      bots: [],
      hostContextOf: NO_WORKTREE_HOST_CONTEXT,
      connected: true,
      loaded: true,
      catalogError: null,
      readAt: 500
    })
    expect(info.totalWorktrees).toBe(1)
    expect(info.unreadWorktreeIds).toEqual(['repo1::/tmp/wt'])
    expect(info.agents).toHaveLength(1)
    expect(info.agents?.[0]?.repo).toBe('doop')
    expect(info.agents?.[0]?.executionHost).toBeUndefined()
    expect(info.lastSeenAgents).toBeUndefined()
  })

  it('stamps executionHost for non-local relayed rows and falls back to lastSeenAgents when offline', () => {
    const info = buildHostWorktreeInfoFromController({
      hostId: 'mac-1',
      worktrees: [baseWorktree({ worktreeId: 'repo1::/srv/wt' })],
      bots: [],
      hostContextOf: () => ({
        hostContextHostId: 'runtime:srv-1',
        hostContextLabel: 'Linux box'
      }),
      connected: false,
      loaded: true,
      catalogError: null,
      readAt: 400
    })
    expect(info.agents).toBeUndefined()
    expect(info.lastSeenAgents?.[0]?.executionHost).toEqual({
      id: 'runtime:srv-1',
      label: 'Linux box'
    })
  })
})
