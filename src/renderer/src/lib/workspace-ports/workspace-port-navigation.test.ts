import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import { goToWorkspacePortOwner } from './workspace-port-actions'

it('accepts a routed port jump without changing the source workspace', () => {
  const worktreeId = 'repo::/feature'
  const group = {
    key: 'feature',
    scanKey: 'local',
    runtimeTarget: { kind: 'local' } as const,
    worktreeId,
    displayName: 'feature',
    ports: []
  }
  const initial = useAppStore.getState()
  vi.stubGlobal('window', {
    api: { ownership: { windowKey: 'main', select: async () => ({ ok: true }) } }
  })
  try {
    useAppStore.setState({
      activeWorktreeId: 'repo::/source',
      worktreesByRepo: { repo: [makeWorktree({ id: worktreeId, repoId: 'repo', hostId: 'local' })] }
    })
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: { [workspaceIdentityOf('local', worktreeId)]: 'other' }
    })
    expect(goToWorkspacePortOwner(group)).toBe(true)
    expect(useAppStore.getState().activeWorktreeId).toBe('repo::/source')
    expect(goToWorkspacePortOwner({ ...group, worktreeId: 'repo::/missing' })).toBe(false)
  } finally {
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    useAppStore.setState(initial, true)
    vi.unstubAllGlobals()
  }
})
