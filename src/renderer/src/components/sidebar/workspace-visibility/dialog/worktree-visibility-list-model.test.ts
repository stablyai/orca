import { describe, expect, it } from 'vitest'
import {
  buildWorktreeVisibilityListItems,
  buildWorktreeVisibilitySourceModel,
  splitWorktreeSourceRootForDisplay
} from './worktree-visibility-list-model'
import {
  makeDetectedWorktree,
  repo
} from '../../worktree-list/grouping/worktree-list-groups-test-fixtures'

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

describe('buildWorktreeVisibilityListItems', () => {
  const decomposed = makeDetectedWorktree({
    displayName: '한글브랜치'.normalize('NFD'),
    path: `/tmp/${'한글폴더'.normalize('NFD')}`
  })
  const ascii = makeDetectedWorktree({ displayName: 'Docs', path: '/tmp/docs' })
  const hidden = [decomposed, ascii]
  const model = buildWorktreeVisibilitySourceModel(repo, hidden, {}, new Set())
  const search = (query: string): string[] =>
    buildWorktreeVisibilityListItems({ repo, model, hidden, query, frozenOrder: null }).flatMap(
      (item) => (item.kind === 'worktree' ? [item.worktree.displayName] : [])
    )

  it('finds decomposed names and paths from composed text and keeps their spelling', () => {
    expect(search('글브'.normalize('NFC'))).toEqual([decomposed.displayName])
    expect(search('글폴'.normalize('NFC'))).toEqual([decomposed.displayName])
    expect(search('DOC')).toEqual(['Docs'])
  })
})
