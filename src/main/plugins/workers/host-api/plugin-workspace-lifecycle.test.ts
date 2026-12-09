import { describe, expect, it } from 'vitest'
import { pluginWorkspaceLifecycle } from './plugin-workspace-lifecycle'
import { listPluginWorkspaces } from './plugin-host-workspace-list'

describe('workspace.list lifecycle', () => {
  const bot = { id: 'b', paused: true, folderWorkspaceId: 'home', chatSessionId: 'actual-home' }
  it('uses the Bot roster, not the titles or activity of its chats', () => {
    const read = pluginWorkspaceLifecycle([bot], (id) => (id === 'worker' ? 'sleeping' : 'awake'))
    expect(read('local', 'folder:home')).toEqual({
      sleep: 'awake',
      bot: { id: 'b', paused: true, homeSessionId: 'actual-home' }
    })
    expect(read('local', 'worker')).toEqual({ sleep: 'sleeping', bot: null })
    expect(read('runtime:offline', 'folder:home')).toEqual({ sleep: 'unknown', bot: null })
    expect(read(null, 'folder:home')).toEqual({ sleep: 'unknown', bot: null })
    expect(
      pluginWorkspaceLifecycle([bot, { ...bot, id: 'other' }], () => 'awake')(
        'local',
        'folder:home'
      ).bot
    ).toBeNull()
  })
  it('projects lifecycle without requesting worktree status; remote host twins never borrow local facts', async () => {
    const roster = pluginWorkspaceLifecycle([bot], () => 'awake')
    const answers: Record<string, unknown> = {
      'worktree.list': {
        worktrees: [
          { id: 'worker', repoId: 'remote', displayName: 'Done', branch: 'main', path: '/x' }
        ]
      },
      'repo.list': { repos: [{ id: 'remote', executionHostId: 'runtime:offline' }] },
      'folderWorkspace.list': {
        folderWorkspaces: [{ id: 'home', name: 'not Home', folderPath: '/local' }]
      }
    }
    const call = async (name: string) => {
      if (!(name in answers)) {
        throw new Error(name)
      }
      return answers[name]
    }
    const list = await listPluginWorkspaces(call, false, call, roster)
    expect(list.workspaces.map((w) => w.lifecycle)).toEqual([
      { sleep: 'unknown', bot: null },
      { sleep: 'awake', bot: { id: 'b', paused: true, homeSessionId: 'actual-home' } }
    ])
    expect((await listPluginWorkspaces(call, false)).workspaces[0]).not.toHaveProperty('lifecycle')
  })
})
