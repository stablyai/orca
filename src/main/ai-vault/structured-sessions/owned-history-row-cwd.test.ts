import { describe, expect, it } from 'vitest'
import { createOwnedRowWorkspaceFolder } from './owned-history-row-cwd'

describe('owned history row folder', () => {
  const folderOf = createOwnedRowWorkspaceFolder()
  const moved = { workspaceId: 'repo-1::/code/new-app', wslDistro: null }

  it("files a moved chat's transcript row under the chat's workspace, dropping old aliases", () => {
    expect(
      folderOf({ cwd: '/code/monorepo/apps/new-app', cwdAliases: ['/x'] }, moved, null)
    ).toEqual({ cwd: '/code/new-app', cwdAliases: [] })
  })

  it('files a chat moved into a parent folder under that parent', () => {
    const mono = { workspaceId: 'repo-1::/mono', wslDistro: null }
    expect(folderOf({ cwd: '/mono/app' }, mono, null)).toEqual({ cwd: '/mono', cwdAliases: [] })
  })

  it('keeps a row that already names the expected folder, by itself or by alias', () => {
    expect(folderOf({ cwd: '/code/new-app' }, moved, null)).toBeNull()
    expect(folderOf({ cwd: '/x', cwdAliases: ['/code/new-app/'] }, moved, null)).toBeNull()
  })

  it('respects a pinned launch folder as the expected folder', () => {
    expect(folderOf({ cwd: '/code/new-app/pkg' }, moved, '/code/new-app/pkg')).toBeNull()
    expect(folderOf({ cwd: '/code/new-app' }, moved, '/code/new-app/pkg')).toEqual({
      cwd: '/code/new-app/pkg',
      cwdAliases: []
    })
  })

  it('leaves WSL rows alone: their Linux paths never equal a Windows workspace root', () => {
    expect(folderOf({ cwd: '/home/dev/app' }, { ...moved, wslDistro: 'Ubuntu' }, null)).toBeNull()
  })
})
