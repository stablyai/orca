import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { wt } from '../../shared/window-ownership/window-ownership.test-fixture'
import {
  folderFallbackSelector,
  matchRepos,
  matchWorktrees,
  maybeResolveLocalPath
} from './open-target-matchers'

const cwd = resolve('/work')
const home = join(homedir(), 'my-repo')
const base = { badgeColor: '', addedAt: 0 }

describe('open target home paths', () => {
  it.each([
    ['~/my-repo', home],
    ['~bob/my-repo', join(cwd, '~bob/my-repo')],
    ['./my-repo', join(cwd, 'my-repo')]
  ])('resolves %s', (raw, expected) => {
    // Windows path keys are case-folded.
    expect(maybeResolveLocalPath(raw, cwd)?.toLowerCase()).toBe(expected.toLowerCase())
  })

  it('matches path:~/ selectors against the home directory', () => {
    const repo = { ...base, id: 'r1', path: home, displayName: 'x' }
    const row = wt(home, 'r1')
    const record = { ...row, parentWorktreeId: null, childWorktreeIds: [], lineage: null, git: row }
    expect(matchRepos([repo], 'path:~/my-repo', cwd, null)).toEqual([repo])
    expect(matchWorktrees([record], 'path:~/my-repo', cwd, null)).toEqual([record])
    expect(folderFallbackSelector('path:~/my-repo', cwd)).toBe(`path:${home}`)
    expect(folderFallbackSelector('name:~/my-repo', cwd)).toBe('name:~/my-repo')
  })

  it('keeps name:~ a name while path:~ means home', () => {
    const atHome = { ...base, id: 'r1', path: homedir(), displayName: 'home' }
    const named = { ...base, id: 'r2', path: join(cwd, 'named'), displayName: '~' }
    expect(matchRepos([atHome, named], 'name:~', cwd, null)).toEqual([named])
    expect(matchRepos([atHome, named], '~', cwd, null)).toEqual([named])
    expect(matchRepos([atHome, named], 'path:~', cwd, null)).toEqual([atHome])
  })

  it('matches name:~/ by name, not by the home path', () => {
    const atHome = { ...base, id: 'r1', path: home, displayName: 'x' }
    const named = { ...base, id: 'r2', path: join(cwd, 'named'), displayName: '~/my-repo' }
    expect(matchRepos([atHome, named], 'name:~/my-repo', cwd, null)).toEqual([named])
  })
})
