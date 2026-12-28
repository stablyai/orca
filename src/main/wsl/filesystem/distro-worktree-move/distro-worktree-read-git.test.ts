// The check moves a worktree's branch away once Git says nothing is uncommitted, so an answer that
// is cut off, late or incomplete must throw instead of reading as "no changes".
import { execFile, execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { runWslProcess, WslResult } from '../../execution/wsl-runner'
import { distroGitMessage, readDistroWorktreeGit } from './distro-worktree-read-git'

const STATUS = ['status', '--porcelain=v2', '-z', '--untracked-files=normal']
let root: string
let folder: string

/** The distro's side for real: the command line runs in a shell here. */
const inShell =
  (change: Partial<WslResult> | ((stdout: string) => string) = {}): typeof runWslProcess =>
  ({ program = '', args = [] }) =>
    new Promise((resolve) => {
      const env = {
        PATH: process.env.PATH,
        HOME: root,
        SHELL: '/bin/sh',
        GIT_CONFIG_NOSYSTEM: '1'
      }
      const child = execFile(program, [...args], { env }, (_error, stdout, stderr) => {
        const result = {
          environmentResolved: true,
          code: child.exitCode,
          stdout,
          stderr,
          timedOut: false
        }
        resolve(
          typeof change === 'function'
            ? { ...result, stdout: change(stdout) }
            : { ...result, ...change }
        )
      })
    })

const knownEnvironment = () => {
  const gitPath = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  return { gitPath, home: root, path: process.env.PATH ?? '' }
}

describe.skipIf(process.platform === 'win32').each([
  ['through the login shell', () => null],
  ['with the PATH and HOME read before', knownEnvironment]
])("a distro worktree's Git answer %s", (_route, environment) => {
  const read = (run: typeof runWslProcess, args = STATUS, path = folder): Promise<string> =>
    readDistroWorktreeGit('Ubuntu', args, path, run, async () => environment())

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'distro-read-git-')))
    folder = join(root, `my "$(touch hit)" wörk\n'tree`)
    execFileSync('git', ['init', '-q', folder])
    writeFileSync(join(root, '.profile'), 'echo welcome; echo noise >&2\n')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('comes back whole for odd folder and file names, without what the profile prints', async () => {
    expect(await read(inShell())).toBe('')
    writeFileSync(join(folder, 'ä b\nc'), '')
    expect(await read(inShell())).toBe('? ä b\nc\0')
  })

  it.each<[string, Parameters<typeof inShell>[0]]>([
    ['a failing exit code', { code: 1 }],
    ['a run that never started', { code: null, stdout: '' }],
    ['a timeout', { timedOut: true }],
    ['cut-off output', { outputTruncated: true }],
    ['output that ends early', (stdout) => stdout.slice(0, -5)]
  ])('throws on %s', async (_name, change) => {
    await expect(read(inShell(change))).rejects.toThrow('distro_worktree_git_unreadable')
  })

  it('throws when Git fails', async () => {
    await expect(read(inShell(), STATUS, join(root, 'gone'))).rejects.toThrow('exit 128')
  })

  it.skipIf(process.getuid?.() === 0)(
    'throws with what Git printed when it leaves out a folder it could not open',
    async () => {
      const hidesErrors = 'git() { command git "$@" 2>/dev/null; }\n'
      writeFileSync(join(root, '.profile'), `echo noise >&2\n${hidesErrors}`)
      const closed = join(folder, 'new')
      mkdirSync(closed)
      writeFileSync(join(closed, 'only-copy.txt'), '')
      chmodSync(closed, 0)
      try {
        const error = await read(inShell()).catch((thrown: unknown) => thrown)
        expect(distroGitMessage(error)).toBe(
          "warning: could not open directory 'new/': Permission denied"
        )
      } finally {
        chmodSync(closed, 0o755)
      }
    }
  )
})
