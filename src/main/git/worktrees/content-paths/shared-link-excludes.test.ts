import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeWorktree } from '../removal/worktree-removal'
import { excludeSharedDirectoryLinks } from './shared-link-excludes'

const USER_RULES = '# mine\nlocal-notes.txt'

describe.skipIf(process.platform === 'win32')('shared link excludes', () => {
  let root: string
  let primary: string
  let excludePath: string

  function git(cwd: string, ...args: string[]): string {
    return execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', cwd, ...args],
      { encoding: 'utf8' }
    )
  }

  function addWorktreeWithLink(name: string, link: string): string {
    const worktree = join(root, name)
    git(primary, 'worktree', 'add', '-q', '-b', name, worktree)
    mkdirSync(join(primary, link), { recursive: true })
    symlinkSync(join(primary, link), join(worktree, link))
    return worktree
  }

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-link-excludes-')))
    primary = join(root, 'primary')
    excludePath = join(primary, '.git', 'info', 'exclude')
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'gitconfig'))
    git(root, 'init', '-q', primary)
    writeFileSync(join(primary, '.gitignore'), 'node_modules/\ncache*/\n')
    git(primary, 'add', '.gitignore')
    git(primary, 'commit', '-q', '-m', 'seed')
    mkdirSync(join(primary, '.git', 'info'), { recursive: true })
    writeFileSync(excludePath, USER_RULES)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  it('hides a link from git add -A until the last worktree using it is removed', async () => {
    const link = 'cache [*]?'
    const first = addWorktreeWithLink('first', link)
    const second = addWorktreeWithLink('second', link)
    await excludeSharedDirectoryLinks(primary, first, [link])
    await excludeSharedDirectoryLinks(primary, second, [link])

    writeFileSync(join(second, 'cache x'), '')
    git(second, 'add', '-A')
    expect(git(second, 'diff', '--cached', '--name-only')).toBe('cache x\n')

    await removeWorktree(primary, first, true)
    git(second, 'check-ignore', '-q', link)

    await removeWorktree(primary, second, true)
    expect(readFileSync(excludePath, 'utf8')).toBe(`${USER_RULES}\n`)
  })

  it('keeps every rule when worktrees are created in parallel', async () => {
    const links = ['cache1', 'cache2', 'cache3', 'cache4']
    const worktrees = links.map((link) => addWorktreeWithLink(`wt-${link}`, link))
    await Promise.all(
      worktrees.map((worktree, index) =>
        excludeSharedDirectoryLinks(primary, worktree, [links[index]])
      )
    )
    for (const [index, worktree] of worktrees.entries()) {
      git(worktree, 'check-ignore', '-q', links[index])
    }
    expect(readFileSync(excludePath, 'utf8').startsWith(`${USER_RULES}\n`)).toBe(true)
  })

  it('leaves unignored directories and an undecodable exclude file alone', async () => {
    const worktree = addWorktreeWithLink('visible', 'sources')
    await excludeSharedDirectoryLinks(primary, worktree, ['sources'])
    expect(readFileSync(excludePath, 'utf8')).toBe(USER_RULES)

    const latin1 = Buffer.from('caf\u00e9\n', 'latin1')
    writeFileSync(excludePath, latin1)
    const linked = addWorktreeWithLink('linked', 'node_modules')
    await excludeSharedDirectoryLinks(primary, linked, ['node_modules'])
    expect(readFileSync(excludePath).equals(latin1)).toBe(true)
  })

  it('drops its rules after an editor saved the file with CRLF', async () => {
    const worktree = addWorktreeWithLink('crlf', 'node_modules')
    await excludeSharedDirectoryLinks(primary, worktree, ['node_modules'])
    writeFileSync(excludePath, readFileSync(excludePath, 'utf8').replaceAll('\n', '\r\n'))
    await removeWorktree(primary, worktree, true)
    expect(readFileSync(excludePath, 'utf8')).toBe('# mine\r\nlocal-notes.txt\r\n')
  })

  it('never swallows user lines written into a damaged block', async () => {
    const damaged = '# >>> Orca shared directory links >>>\n/old\nuser-rule\n'
    writeFileSync(excludePath, damaged)
    const worktree = addWorktreeWithLink('damaged', 'node_modules')
    await excludeSharedDirectoryLinks(primary, worktree, ['node_modules'])
    git(worktree, 'check-ignore', '-q', 'node_modules')
    await removeWorktree(primary, worktree, true)
    expect(readFileSync(excludePath, 'utf8')).toBe(damaged)
  })

  it('keeps new files visible in a checkout that tracks the shared directory', async () => {
    const tracking = join(root, 'tracking')
    git(primary, 'worktree', 'add', '-q', '-b', 'tracking', tracking)
    mkdirSync(join(tracking, 'node_modules'))
    writeFileSync(join(tracking, 'node_modules', 'tracked.js'), '')
    git(tracking, 'rm', '-q', '.gitignore')
    git(tracking, 'add', '-A')
    git(tracking, 'commit', '-q', '-m', 'track dependencies')

    const linked = addWorktreeWithLink('linked', 'node_modules')
    await excludeSharedDirectoryLinks(primary, linked, ['node_modules'])
    expect(git(linked, 'status', '--porcelain')).toBe('')

    const newFile = join(tracking, 'node_modules', 'new.js')
    writeFileSync(newFile, '')
    expect(git(tracking, 'status', '--porcelain')).toBe('?? node_modules/new.js\n')
    await expect(removeWorktree(primary, tracking, false)).rejects.toThrow()
    expect(existsSync(newFile)).toBe(true)
  })

  it('keeps a directory hidden when the global excludes file already ignores it', async () => {
    const globalExcludes = join(root, 'global-excludes')
    writeFileSync(globalExcludes, 'node_modules/\n')
    git(root, 'config', '--file', join(root, 'gitconfig'), 'core.excludesFile', globalExcludes)
    const linked = addWorktreeWithLink('linked', 'node_modules')
    writeFileSync(join(primary, 'node_modules', 'dependency.js'), '')
    await excludeSharedDirectoryLinks(primary, linked, ['node_modules'])
    git(linked, 'check-ignore', '-q', 'node_modules')

    git(primary, 'checkout', '-q', '-b', 'pages')
    git(primary, 'rm', '-q', '.gitignore')
    git(primary, 'commit', '-q', '-m', 'no ignore file')
    expect(git(primary, 'status', '--porcelain')).toBe('')
  })

  it('keeps a directory hidden when a relative excludes file already ignores it', async () => {
    writeFileSync(join(primary, '.gitignore.local'), '.gitignore.local\nnode_modules/\n')
    git(primary, 'config', 'core.excludesFile', '.gitignore.local')
    const linked = addWorktreeWithLink('linked', 'node_modules')
    writeFileSync(join(primary, 'node_modules', 'dependency.js'), '')
    git(primary, 'checkout', '-q', '-b', 'pages')
    git(primary, 'rm', '-q', '.gitignore')
    git(primary, 'commit', '-q', '-m', 'no ignore file')

    await excludeSharedDirectoryLinks(primary, linked, ['node_modules'])
    git(linked, 'check-ignore', '-q', 'node_modules')
    expect(git(primary, 'status', '--porcelain')).toBe('')
  })
})
