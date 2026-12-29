import { describe, expect, it, vi } from 'vitest'
import { defaultUsageProjectLabel, normalizeComparablePath } from './usage-path-comparison'
import { createUsageWorktreeResolver } from './usage-worktree-resolver'

// Never wake a distro to compare recorded session paths.
vi.mock('node:fs/promises', () => ({ realpath: async (path: string) => path }))

describe('usage path comparison', () => {
  it('keeps a literal backslash in a POSIX path and project label', () => {
    expect(normalizeComparablePath('/home/u/work\\archive/repo', 'linux')).toBe(
      '/home/u/work\\archive/repo'
    )
    expect(defaultUsageProjectLabel('/home/u/work\\archive/repo')).toBe('work\\archive/repo')
  })

  it('folds composed/decomposed spellings together on macOS only', () => {
    const composed = '/Users/u/caf\u00e9/repo'
    const decomposed = '/Users/u/cafe\u0301/repo'
    expect(normalizeComparablePath(decomposed, 'darwin')).toBe(
      normalizeComparablePath(composed, 'darwin')
    )
    // Linux filesystems are byte-exact, so the spellings stay distinct there.
    expect(normalizeComparablePath(decomposed, 'linux')).toBe(decomposed)
  })

  it('folds separators and case for Windows-spelled paths', () => {
    expect(normalizeComparablePath('C:\\Users\\U\\Repo')).toBe('c:/users/u/repo')
    expect(defaultUsageProjectLabel('C:\\Users\\U\\Repo')).toBe('U/Repo')
  })

  it('keeps WSL case siblings distinct across share aliases and nested usage', async () => {
    const resolve = await createUsageWorktreeResolver(
      ['Demo', 'demo'].map((name) => ({
        repoId: 'repo',
        worktreeId: name,
        displayName: name,
        path: `\\\\wsl$\\Ubuntu\\home\\${name}`
      }))
    )
    expect(resolve('\\\\wsl$\\Ubuntu\\home\\demo\\src')?.worktreeId).toBe('demo')
    expect(resolve('//wsl.localhost/ubuntu/home/Demo/src')?.worktreeId).toBe('Demo')
    expect(resolve('//wsl.localhost/ubuntu/home/DEMO/src')).toBeNull()
    expect(normalizeComparablePath('\\\\wsl$\\Ubuntu\\home\\Demo')).toBe(
      '//wsl.localhost/ubuntu/home/Demo'
    )
  })
})
