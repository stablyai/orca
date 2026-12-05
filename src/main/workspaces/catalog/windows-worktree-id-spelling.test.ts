import { describe, expect, it } from 'vitest'
import { composeWorktreeId } from '../../../shared/worktree/id'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { preferStoredWindowsWorktreeSpelling } from './windows-worktree-id-spelling'

const repo = { id: 'repo-1' }
const row = (path: string): GitWorktreeInfo => ({
  path,
  head: 'abc',
  branch: 'refs/heads/main',
  isBare: false,
  isMainWorktree: true
})
const ids = (rows: GitWorktreeInfo[]) => rows.map((r) => composeWorktreeId(repo.id, r.path))
const prefer = (listed: string[], stored: string[]) =>
  ids(
    preferStoredWindowsWorktreeSpelling(repo, listed.map(row), () =>
      stored.map((path) => composeWorktreeId(repo.id, path))
    )
  )

// Windows git lists C:/…; WSL git, translated, lists C:\…: one checkout must keep one id (#57087 bisect).
describe('preferStoredWindowsWorktreeSpelling', () => {
  const windows = 'C:/Users/runneradmin/AppData/Local/Temp/orca-e2e-repo'
  const wsl = 'C:\\Users\\runneradmin\\AppData\\Local\\Temp\\orca-e2e-repo'

  it('keeps the Windows-git id when WSL git lists the same checkout', () => {
    expect(prefer([wsl], [windows])).toEqual([composeWorktreeId(repo.id, windows)])
  })

  it('keeps the WSL-git id when Windows git lists the same checkout', () => {
    expect(prefer([windows], [wsl])).toEqual([composeWorktreeId(repo.id, wsl)])
  })

  it('matches drive letter and folder case', () => {
    expect(prefer(['c:\\users\\RunnerAdmin\\x'], ['C:/Users/runneradmin/x'])).toEqual([
      composeWorktreeId(repo.id, 'C:/Users/runneradmin/x')
    ])
  })

  it('never merges two different paths', () => {
    expect(prefer(['C:\\work\\a', 'C:\\work\\b'], ['C:/work/a-other', 'C:/work/c'])).toEqual(
      ids([row('C:\\work\\a'), row('C:\\work\\b')])
    )
  })

  it('keeps a new checkout, a listed id that has metadata, and ambiguous stored spellings as listed', () => {
    expect(prefer([wsl], [])).toEqual([composeWorktreeId(repo.id, wsl)])
    expect(prefer([wsl], [wsl, windows])).toEqual([composeWorktreeId(repo.id, wsl)])
    expect(prefer([wsl], [windows, windows.toUpperCase()])).toEqual([
      composeWorktreeId(repo.id, wsl)
    ])
  })

  it('leaves two listed spellings of one path for the later collapse', () => {
    expect(prefer([wsl, windows], [windows])).toEqual(ids([row(wsl), row(windows)]))
  })

  it('touches only local repos', () => {
    const remote = { id: repo.id, connectionId: 'ssh-1' }
    const listed = [row(wsl)]
    expect(
      preferStoredWindowsWorktreeSpelling(remote, listed, () => [
        composeWorktreeId(repo.id, windows)
      ])
    ).toBe(listed)
  })
})
