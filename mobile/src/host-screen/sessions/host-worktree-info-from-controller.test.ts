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
      parentPaneKey: null,
      agentType: 'claude',
      state: 'working',
      stateStartedAt: 100,
      updatedAt: 200,
      prompt: 'Fix tests',
      taskTitle: null,
      displayName: null,
      lastAssistantMessage: 'Running vitest',
      toolName: null,
      toolInput: null,
      interrupted: false
    }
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
      worktrees: [baseWorktree({ worktreeId: 'repo1::/srv/wt', hostId: 'runtime:srv-1' })],
      bots: [],
      hostContextOf: NO_WORKTREE_HOST_CONTEXT,
      hostLabelById: new Map([['runtime:srv-1', 'Linux box']]),
      serverHosts: [{ hostId: 'runtime:srv-2', label: 'Idle relay' }],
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
    expect(info.lastSeenAgents?.[0]?.repoHostId).toBe('runtime:srv-1')
    expect(info.threadHosts).toEqual([
      { id: 'runtime:srv-2', label: 'Idle relay' },
      { id: 'runtime:srv-1', label: 'Linux box' }
    ])
  })

  it('preserves SSH repoHostId without setting runtime executionHost', () => {
    const info = buildHostWorktreeInfoFromController({
      hostId: 'mac-1',
      worktrees: [baseWorktree({ worktreeId: 'repo-ssh::/home/u/app', repoId: 'repo-ssh' })],
      bots: [],
      hostContextOf: NO_WORKTREE_HOST_CONTEXT,
      repoHostIdByRepoId: new Map([['repo-ssh', 'ssh:box']]),
      connected: true,
      loaded: true,
      catalogError: null,
      readAt: 600
    })
    expect(info.agents?.[0]?.repoHostId).toBe('ssh:box')
    expect(info.agents?.[0]?.executionHost).toBeUndefined()
  })

  it('excludes unavailable and update-needed relay rows from live agents and unread ids', () => {
    const info = buildHostWorktreeInfoFromController({
      hostId: 'mac-1',
      worktrees: [
        baseWorktree({ worktreeId: 'local::/w', unread: true }),
        baseWorktree({ worktreeId: 'ready::/w', hostId: 'runtime:ready-1', unread: true }),
        baseWorktree({ worktreeId: 'down::/w', hostId: 'runtime:down-1', unread: true }),
        baseWorktree({ worktreeId: 'old::/w', hostId: 'runtime:old-1', unread: true })
      ],
      bots: [],
      hostContextOf: NO_WORKTREE_HOST_CONTEXT,
      serverHosts: [
        { hostId: 'runtime:ready-1', label: 'Ready relay', relay: 'ready' },
        { hostId: 'runtime:down-1', label: 'Down relay', relay: 'unavailable' },
        { hostId: 'runtime:old-1', label: 'Old relay', relay: 'update-needed' }
      ],
      connected: true,
      loaded: true,
      catalogError: null,
      readAt: 700
    })
    expect(info.agents?.map((entry) => entry.worktreeId)).toEqual(['local::/w', 'ready::/w'])
    expect(info.unreadWorktreeIds).toEqual(['local::/w', 'ready::/w'])
    expect(info.threadHosts).toEqual([{ id: 'runtime:ready-1', label: 'Ready relay' }])
  })
})
