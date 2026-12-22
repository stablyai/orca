import { describe, expect, it } from 'vitest'
import { tabStartUsesRuntimeCreate } from './window-tab-start-in-main'

const worktreeId = 'wt-1'

function stateWithWorktree(path: string) {
  return {
    folderWorkspaces: [],
    repos: [],
    worktreesByRepo: { repo: [{ id: worktreeId, path, repoId: 'repo' }] }
  } as unknown as Parameters<typeof tabStartUsesRuntimeCreate>[0]
}

describe('tabStartUsesRuntimeCreate', () => {
  it('uses the runtime wrapper for a local main-started terminal', () => {
    const state = stateWithWorktree('/home/user/project')

    expect(tabStartUsesRuntimeCreate(state, { worktreeId }, undefined)).toBe(true)
  })

  it('uses the runtime wrapper for a remote terminal', () => {
    const state = {
      ...stateWithWorktree('/home/user/project'),
      repos: [{ id: worktreeId, connectionId: 'remote-1' }]
    } as unknown as Parameters<typeof tabStartUsesRuntimeCreate>[0]

    expect(tabStartUsesRuntimeCreate(state, { worktreeId }, undefined)).toBe(true)
  })

  it('leaves a WSL window spawn to apply the wrapper before spawning', () => {
    const state = stateWithWorktree('\\\\wsl.localhost\\Ubuntu\\home\\user\\project')

    expect(tabStartUsesRuntimeCreate(state, { worktreeId }, undefined)).toBe(false)
  })
})
