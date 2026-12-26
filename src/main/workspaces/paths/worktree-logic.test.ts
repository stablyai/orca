import { describe, expect, it, vi } from 'vitest'
import {
  getWorktreeNameGitPlatform,
  sanitizeWorktreeBranchName,
  sanitizeWorktreeName
} from './worktree-logic'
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
