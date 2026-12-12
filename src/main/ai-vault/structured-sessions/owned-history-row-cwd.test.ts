import { describe, expect, it } from 'vitest'
import { createOwnedRowWorkspaceFolder } from './owned-history-row-cwd'

describe('owned history row folder', () => {
  const folderOf = createOwnedRowWorkspaceFolder()
  const moved = { workspaceId: 'repo-1::/code/new-app', wslDistro: null }

  it("files a moved chat's transcript row under the chat's workspace, dropping old aliases", () => {
    expect(folderOf({ cwd: '/code/monorepo/apps/new-app', cwdAliases: ['/x'] }, moved)).toEqual({
      cwd: '/code/new-app',
      cwdAliases: []
    })
  })

  it('keeps a row already inside the workspace, sub-folders included', () => {
    expect(folderOf({ cwd: '/code/new-app/packages/api' }, moved)).toBeNull()
    expect(folderOf({ cwd: '/code/new-app' }, moved)).toBeNull()
  })

  it('leaves WSL rows alone: their Linux paths never equal a Windows workspace root', () => {
    expect(folderOf({ cwd: '/home/dev/app' }, { ...moved, wslDistro: 'Ubuntu' })).toBeNull()
  })
})
