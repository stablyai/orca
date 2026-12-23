import { describe, expect, it } from 'vitest'
import {
  buildWorktreeVisibilityListItems,
  buildWorktreeVisibilitySourceModel,
  getHiddenWorktreeDetail,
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

describe('getHiddenWorktreeDetail', () => {
  const detail = (branch: string, folder: string): string =>
    getHiddenWorktreeDetail(
      repo,
      { kind: 'built-in', id: 'claude' },
      makeDetectedWorktree({
        displayName: branch,
        path: `${repo.path}/.claude/worktrees/${folder}`
      })
    )

  it('shows the folder in any script unless it only flattens the branch', () => {
    expect(detail('功能/支付', '旧目录')).toBe('旧目录')
    expect(detail('feature/支付', 'feature-登录')).toBe('feature-登录')
    expect(detail('feat/🚀', 'feat-🐛')).toBe('feat-🐛')
    expect(detail('功能/登录', '功能-登录')).toBe('')
    expect(detail('功能\u3000登录\u00a0页', '功能-登录-页')).toBe('')
    expect(detail('한글/브랜치', '한글-브랜치'.normalize('NFD'))).toBe('')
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
