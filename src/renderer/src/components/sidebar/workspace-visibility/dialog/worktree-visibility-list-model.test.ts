import { describe, expect, it } from 'vitest'
import { splitWorktreeSourceRootForDisplay } from './worktree-visibility-list-model'

describe('splitWorktreeSourceRootForDisplay', () => {
  it('keeps the folder whole and never blanks a filesystem root', () => {
    expect(splitWorktreeSourceRootForDisplay('/Users/me/agents/')).toEqual({
      head: '/Users/me/',
      folder: 'agents'
    })
    expect(splitWorktreeSourceRootForDisplay('C:\\work\\worktrees\\')).toEqual({
      head: 'C:\\work\\',
      folder: 'worktrees'
    })
    expect(splitWorktreeSourceRootForDisplay('/')).toEqual({ head: '', folder: '/' })
    expect(splitWorktreeSourceRootForDisplay('C:\\')).toEqual({ head: '', folder: 'C:\\' })
  })
})
