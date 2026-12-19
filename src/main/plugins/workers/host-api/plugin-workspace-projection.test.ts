import { describe, expect, it } from 'vitest'
import { projectPluginWorkspaceContext } from './plugin-workspace-projection'

describe('projectPluginWorkspaceContext', () => {
  it('projects chat launch folders relative to the workspace across path forms', () => {
    const base = {
      worktreeId: 'worktree',
      activeSessionId: 'chat-1',
      branch: 'main',
      displayName: 'Workspace',
      terminals: []
    }

    expect(
      projectPluginWorkspaceContext(
        { ...base, path: '/srv/repo', activeSessionFolder: '/srv/repo' },
        []
      )?.activeSessionFolder
    ).toBe('')
    expect(
      projectPluginWorkspaceContext(
        { ...base, path: '/srv/repo', activeSessionFolder: '/srv/repo/src/chat' },
        []
      )?.activeSessionFolder
    ).toBe('src/chat')
    expect(
      projectPluginWorkspaceContext(
        { ...base, path: 'C:\\Repo', activeSessionFolder: 'c:\\repo\\src\\chat' },
        []
      )?.activeSessionFolder
    ).toBe('src/chat')
    expect(
      projectPluginWorkspaceContext(
        {
          ...base,
          path: '\\\\Server\\Share\\Repo',
          activeSessionFolder: '\\\\Server\\Share\\Repo\\src\\chat'
        },
        []
      )?.activeSessionFolder
    ).toBe('src/chat')
    expect(
      projectPluginWorkspaceContext(
        { ...base, path: '/srv/repo', activeSessionFolder: '/srv/elsewhere' },
        []
      )?.activeSessionFolder
    ).toBeUndefined()
  })
})
