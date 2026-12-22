import { describe, expect, it } from 'vitest'
import { tabStartUsesRuntimeCreate } from './window-tab-start-in-main'
import { createTestStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../../../slices/worktrees/worktree.test-fixture'

const worktreeId = 'repo::/home/user/project'

function stateWithWorktree(path: string, connectionId?: string) {
  const store = createTestStore()
  store.setState({
    repos: [
      {
        id: 'repo',
        path: '/home/user/project',
        displayName: 'Project',
        badgeColor: '#000',
        addedAt: 0,
        ...(connectionId ? { connectionId } : {})
      }
    ],
    worktreesByRepo: { repo: [makeWorktree({ id: worktreeId, repoId: 'repo', path })] }
  })
  return store.getState()
}

describe('tabStartUsesRuntimeCreate', () => {
  it('uses the runtime wrapper for a local main-started terminal', () => {
    const state = stateWithWorktree('/home/user/project')

    expect(tabStartUsesRuntimeCreate(state, { worktreeId }, undefined)).toBe(true)
  })

  it('uses the runtime wrapper for a remote terminal', () => {
    const state = stateWithWorktree('/home/user/project', 'remote-1')

    expect(tabStartUsesRuntimeCreate(state, { worktreeId }, undefined)).toBe(true)
  })

  it('leaves a WSL window spawn to apply the wrapper before spawning', () => {
    const state = stateWithWorktree('\\\\wsl.localhost\\Ubuntu\\home\\user\\project')

    expect(tabStartUsesRuntimeCreate(state, { worktreeId }, undefined)).toBe(false)
  })
})
