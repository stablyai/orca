import { describe, expect, it, vi } from 'vitest'
import {
  computeWorktreePath,
  getWorktreeNameGitPlatform,
  sanitizeWorktreeBranchName,
  sanitizeWorktreeName
} from './worktree-logic'
import { formatWorktreeFolderName } from './worktree-name-sanitization'
import { getWorktreeFolderNameParts } from '../creation/worktree-create-candidates'
import {
  areWorktreePathsEqual,
  isWorktreePathDescendant
} from '../../git/worktrees/catalog/worktree-path-comparison'

describe('sanitizeWorktreeName', () => {
  it('prefixes Windows device names, which Git for Windows cannot create a folder or ref for', () => {
    expect(sanitizeWorktreeName('con', 'win32')).toBe('_con')
    expect(sanitizeWorktreeName('AUX', 'win32')).toBe('_AUX')
    expect(sanitizeWorktreeName('nul.txt', 'win32')).toBe('_nul.txt')
    expect(sanitizeWorktreeName('com0', 'win32')).toBe('com0')
    expect(sanitizeWorktreeName('console', 'win32')).toBe('console')
    expect(sanitizeWorktreeName('COM10', 'win32')).toBe('COM10')
    expect(sanitizeWorktreeBranchName('con', 'win32')).toBe('_con')
    expect(sanitizeWorktreeBranchName('aux/nul.txt', 'win32')).toBe('_aux/_nul.txt')
    expect(sanitizeWorktreeBranchName('fix/console', 'win32')).toBe('fix/console')
  })

  it('keeps Windows device names off Windows', () => {
    expect(sanitizeWorktreeName('con', 'linux')).toBe('con')
    expect(sanitizeWorktreeBranchName('aux/nul.txt', 'linux')).toBe('aux/nul.txt')
  })

  it('keeps Windows device names for WSL-backed repos on Windows', () => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    try {
      expect(getWorktreeNameGitPlatform('C:\\repo', {})).toBe('win32')
      expect(getWorktreeNameGitPlatform('C:\\repo', { wslDistro: 'Ubuntu' })).toBe('linux')
      expect(getWorktreeNameGitPlatform('\\\\wsl$\\Ubuntu\\home\\me\\repo', {})).toBe('linux')
      expect(getWorktreeNameGitPlatform('//wsl.localhost/Ubuntu/home/me/repo', {})).toBe('linux')
    } finally {
      platform.mockRestore()
    }
  })
})

describe('sanitizeWorktreeBranchName', () => {
  it('rewrites reserved .lock ref components, folding a preceding dash', () => {
    expect(sanitizeWorktreeBranchName('fix-.lock/item.lock.lock')).toBe('fix-lock/item.lock-lock')
  })
})

describe('areWorktreePathsEqual', () => {
  it('keeps WSL-owned POSIX paths case-sensitive on Windows', () => {
    expect(areWorktreePathsEqual('/home/dev/Repo', '/home/dev/repo', 'win32')).toBe(false)
  })
})

describe('isWorktreePathDescendant', () => {
  it.each([
    ['/repo/wt/main', '/repo/wt', 'linux', true],
    ['/repo/wt', '/repo/wt', 'linux', false],
    ['/repo/wt-main', '/repo/wt', 'linux', false],
    ['/repo/WT/main', '/repo/wt', 'win32', false],
    ['/repo', '/', 'linux', true],
    ['/private/tmp/p/wt/main', '/tmp/p/wt', 'darwin', true],
    ['C:/Users/Dev/Project/wt/main', 'c:\\users\\dev\\project\\wt\\', 'win32', true],
    ['C:/Users/Dev/Project/wt-main', 'C:\\Users\\Dev\\Project\\wt', 'win32', false],
    ['C:/wt/main', 'C:\\', 'win32', true],
    ['D:\\wt\\main', 'C:\\', 'win32', false],
    ['//wsl.localhost/Ubuntu/home', '//wsl.localhost/ubuntu', 'win32', true],
    ['//wsl.localhost/Ubuntu/home/dev/wt/main', '\\\\wsl$\\ubuntu\\home\\dev\\wt', 'win32', true],
    [
      '//wsl.localhost/Ubuntu/home/dev/WT/main',
      '//wsl.localhost/Ubuntu/home/dev/wt',
      'win32',
      false
    ],
    ['/home/dev/wt/main', 'C:\\home\\dev\\wt', 'win32', false]
  ] as const)('%s inside %s on %s: %s', (child, parent, platform, expected) => {
    expect(isWorktreePathDescendant(child, parent, platform)).toBe(expected)
  })
})

function format(
  pattern: string | undefined,
  name: string,
  salt = '',
  repoName = 'my-repo',
  gitPlatform: NodeJS.Platform = 'linux'
): string {
  return formatWorktreeFolderName({ pattern, repoName, name, salt, gitPlatform })
}

describe('formatWorktreeFolderName', () => {
  it.each([
    [undefined, 'feature', '', 'feature'],
    ['{name}{salt}', 'feature', '-2', 'feature-2'],
    ['{repo}-{name}', 'feature', '', 'my-repo-feature'],
    ['{repo}-{name}{salt}', 'feature', '-3', 'my-repo-feature-3'],
    ['{repo}-{name}', 'feature', '-2', 'my-repo-feature-2'],
    ['{salt}{name}', 'feature', '-2', '2feature'],
    ['-{name}.', 'feature', '', 'feature'],
    ['{repo}--{name}', 'feature', '', 'my-repo-feature']
  ])('fills %s with %s%s as %s', (pattern, name, salt, expected) => {
    expect(format(pattern, name, salt)).toBe(expected)
  })

  it.each(['', '{branch}', '{repo}', '../{name}', '{repo}/{name}', '{name'])(
    'falls back to {name}{salt} for the invalid pattern %j',
    (pattern) => {
      expect(format(pattern, 'feature', '-2')).toBe('feature-2')
    }
  )

  it.each([
    ['my repo!', 'my-repo-feature'],
    ['My:Repo?', 'My-Repo-feature'],
    ['.hidden.', 'hidden-feature'],
    ['...', 'feature']
  ])('sanitizes the repo name %j', (repoName, expected) => {
    expect(format('{repo}-{name}', 'feature', '', repoName)).toBe(expected)
  })

  it('escapes Windows device names the pattern produces', () => {
    expect(format('{repo}', 'x', '', 'con', 'win32')).toBe('x')
    expect(format('{repo}.{name}', 'x', '', 'con', 'win32')).toBe('_con.x')
    expect(format('{repo}.{name}', 'x', '', 'con', 'linux')).toBe('con.x')
  })

  it('falls back when the folder name would exceed 255 bytes', () => {
    expect(format('{repo}-{name}', 'feature', '', 'r'.repeat(250))).toBe('feature')
  })

  it('keeps every retry of one name in a distinct folder', () => {
    const folders = new Set(
      ['', '-2', '-3'].map((salt) => format('{repo}-{name}', 'feature', salt))
    )
    expect(folders.size).toBe(3)
  })
})

describe('computeWorktreePath', () => {
  it('applies the folder pattern beside or inside the repo folder', () => {
    const flat = { workspaceDir: '/home/user', nestWorkspaces: false }
    const pattern = { worktreeFolderNamePattern: '{repo}-{name}' }
    expect(computeWorktreePath('feature', '/home/user/my-repo', flat)).toBe('/home/user/feature')
    expect(computeWorktreePath('feature', '/home/user/my-repo', { ...flat, ...pattern })).toBe(
      '/home/user/my-repo-feature'
    )
    expect(
      computeWorktreePath('feature', '/srv/my-repo.git', {
        workspaceDir: '/srv/wt',
        nestWorkspaces: true,
        ...pattern
      })
    ).toBe('/srv/wt/my-repo/my-repo-feature')
  })

  it('keeps the name the caller sanitized when the pattern adds nothing', () => {
    const settings = { workspaceDir: 'C:\\Users\\user\\wt', nestWorkspaces: false }
    expect(computeWorktreePath('con', 'C:\\repos\\my-repo', settings)).toBe(
      'C:\\Users\\user\\wt\\con'
    )
  })

  it('keeps Linux names for worktrees mirrored into WSL', () => {
    const root = '\\\\wsl.localhost\\Ubuntu\\home\\user\\orca\\workspaces'
    const settings = { workspaceDir: root, nestWorkspaces: false }
    expect(computeWorktreePath('con', 'C:\\repos\\my-repo', settings)).toBe(`${root}\\con`)
  })

  it('keeps Linux names for a WSL checkout', () => {
    const root = '\\\\wsl.localhost\\Ubuntu\\home\\user'
    const settings = { workspaceDir: root, nestWorkspaces: false }
    expect(computeWorktreePath('con', `${root}\\my-repo`, settings)).toBe(`${root}\\con`)
  })
})

describe('getWorktreeFolderNameParts', () => {
  it.each([
    ['feature', 'feature', false, { name: 'feature', salt: '' }],
    ['feature', 'feature-2', false, { name: 'feature', salt: '-2' }],
    ['anchovy', 'anchovy-2', true, { name: 'anchovy-2', salt: '' }],
    ['feature', 'other', false, { name: 'other', salt: '' }]
  ])('splits %s retried as %s (generated %s)', (base, candidate, generated, expected) => {
    expect(getWorktreeFolderNameParts(base, candidate, generated)).toEqual(expected)
  })
})
