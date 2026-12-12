import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  captureWorktreeSnapshot,
  compareWorktreeSnapshots,
  hashFile,
  WorktreeSnapshotSchema
} from './worktree-snapshot'

const posix = it.skipIf(process.platform === 'win32')
const posixUser = it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)
const tempDirs: string[] = []

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'orca-readonly-')))
  tempDirs.push(dir)
  return dir
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  })
}

function write(root: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}

function repository(root = tempDir()): string {
  mkdirSync(root, { recursive: true })
  git(root, 'init', '-q', '-b', 'main')
  write(root, '.gitignore', 'ignored\n')
  write(root, 'tracked', 'one\n')
  write(root, 'removed', 'one\n')
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'init')
  return root
}

async function snapshot(cwd: string) {
  const captured = await captureWorktreeSnapshot(cwd)
  if (!captured) {
    throw new Error('expected a Git worktree')
  }
  return captured
}

async function changesFrom(cwd: string, change: () => void) {
  // The baseline is compared as it comes back from the database.
  const baseline = WorktreeSnapshotSchema.parse(JSON.parse(JSON.stringify(await snapshot(cwd))))
  change()
  return compareWorktreeSnapshots(baseline, await snapshot(cwd))
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('read-only worktree snapshot', () => {
  it('finds no change in a dirty worktree left alone, and ignores Git-ignored files', async () => {
    const root = repository()
    write(root, 'tracked', 'dirty\n')
    write(root, 'untracked', 'new\n')
    repository(path.join(root, 'nested'))
    write(root, 'nested/tracked', 'dirty\n')
    const result = await changesFrom(root, () => {
      write(root, 'ignored', 'x')
      write(root, 'nested/ignored', 'x')
    })
    expect(result).toEqual({ violation: null, unverified: [] })
  })

  it('reports edits to files that were already dirty, alongside new and deleted ones', async () => {
    const root = repository()
    write(root, 'tracked', 'dirty\n')
    write(root, 'gone', 'x')
    const { violation } = await changesFrom(root, () => {
      write(root, 'tracked', 'DIRTY\n')
      write(root, 'new', 'x')
      rmSync(path.join(root, 'gone'))
      rmSync(path.join(root, 'removed'))
    })
    expect(violation).toMatchObject({
      headChanged: false,
      added: ['new'],
      modified: ['tracked'],
      deleted: ['gone', 'removed']
    })
  })

  it('reports a commit and a branch switch that leave the files clean', async () => {
    const root = repository()
    const committed = await changesFrom(root, () => {
      git(root, 'commit', '-q', '--allow-empty', '-m', 'empty')
    })
    expect(committed.violation).toMatchObject({ headChanged: true, modified: [] })
    const switched = await changesFrom(root, () => {
      git(root, 'switch', '-q', '-c', 'other')
    })
    expect(switched.violation?.headChanged).toBe(true)
  })

  it('reports a staged blob changed on its own, at the root and in a nested repository', async () => {
    const root = repository()
    const nested = repository(path.join(root, 'nested'))
    for (const cwd of [root, nested]) {
      write(cwd, 'tracked', 'staged\n')
      git(cwd, 'add', 'tracked')
      write(cwd, 'tracked', 'on disk\n')
    }
    const { violation } = await changesFrom(root, () => {
      for (const cwd of [root, nested]) {
        const blob = git(cwd, 'hash-object', '-w', '.gitignore').trim()
        git(cwd, 'update-index', '--cacheinfo', `100644,${blob},tracked`)
      }
    })
    expect(violation).toMatchObject({ modified: ['nested/tracked', 'tracked'], added: [] })
  })

  it('reports a commit inside a nested repository', async () => {
    const root = repository()
    const nested = repository(path.join(root, 'nested'))
    const { violation } = await changesFrom(root, () => {
      git(nested, 'commit', '-q', '--allow-empty', '-m', 'empty')
    })
    expect(violation).toMatchObject({ headChanged: false, modified: ['nested/'] })
  })

  it('throws instead of reading a failed status as clean, at the root and when nested', async () => {
    const root = repository()
    const nested = repository(path.join(root, 'nested'))
    write(nested, '.git/index', 'not an index')
    await expect(captureWorktreeSnapshot(root)).rejects.toThrow()
    write(root, '.git/index', 'not an index')
    await expect(captureWorktreeSnapshot(root)).rejects.toThrow()
  })

  it('returns null only where Git finds no repository', async () => {
    const root = tempDir()
    await expect(captureWorktreeSnapshot(root)).resolves.toBeNull()
    write(root, '.git', `gitdir: ${path.join(root, 'missing')}\n`)
    await expect(captureWorktreeSnapshot(root)).rejects.toThrow()
    await expect(captureWorktreeSnapshot(path.join(root, 'missing'))).rejects.toThrow()
  })

  it('keeps the fingerprint of a file named __proto__ when the baseline is stored', async () => {
    const root = repository()
    write(root, '__proto__', 'one\n')
    const captured = await snapshot(root)
    const stored = WorktreeSnapshotSchema.parse(JSON.parse(JSON.stringify(captured)))
    const fingerprint = stored.entries.find((entry) => entry.path === '__proto__')
    expect(fingerprint?.content).toMatchObject({
      sha256: '2c8b08da5ce60398e1f19af0e5dccc744df274b826abe585eaba68c525434806'
    })
    expect(fingerprint).toEqual(captured.entries[0])
    write(root, '__proto__', 'two\n')
    expect(compareWorktreeSnapshots(stored, await snapshot(root)).violation?.modified).toEqual([
      '__proto__'
    ])
  })

  posix('reads a root with a trailing space, from a subdirectory and through a link', async () => {
    const parent = tempDir()
    const root = repository(path.join(parent, 'repo '))
    write(root, 'sub/file', 'x')
    symlinkSync(path.join(root, 'sub'), path.join(parent, 'link'))
    for (const cwd of [root, path.join(root, 'sub'), path.join(parent, 'link')]) {
      expect((await snapshot(cwd)).entries).toMatchObject([
        { path: 'sub/file', content: { kind: 'file', size: 1 } }
      ])
    }
  })

  posixUser('claims nothing about a file it cannot read, and still reports others', async () => {
    const root = repository()
    write(root, 'locked', 'x')
    chmodSync(path.join(root, 'locked'), 0o000)
    const untouched = await changesFrom(root, () => {})
    expect(untouched).toEqual({ violation: null, unverified: ['locked'] })
    const edited = await changesFrom(root, () => write(root, 'new', 'x'))
    expect(edited).toMatchObject({ violation: { added: ['new'] }, unverified: ['locked'] })
  })

  posix('stops one byte past the recorded size of a file that keeps growing', async () => {
    const signal = AbortSignal.timeout(5_000)
    await expect(hashFile('/dev/zero', 1024, signal)).resolves.toBeNull()
    const file = path.join(tempDir(), 'log')
    writeFileSync(file, 'abc')
    await expect(hashFile(file, 3, signal)).resolves.toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    )
    appendFileSync(file, 'd')
    await expect(hashFile(file, 3, signal)).resolves.toBeNull()
  })

  it('does not call a file changed when only one capture had bytes left to hash it', () => {
    const entry = (content: { mtimeMs: number; sha256?: string }) => ({
      head: 'main abc',
      entries: [
        {
          path: 'nested/big',
          status: '??',
          content: { kind: 'file' as const, executable: false, size: 9, ctimeMs: 1, ...content }
        }
      ]
    })
    const hashed = entry({ mtimeMs: 1, sha256: 'a' })
    expect(compareWorktreeSnapshots(hashed, entry({ mtimeMs: 1 }))).toEqual({
      violation: null,
      unverified: []
    })
    expect(compareWorktreeSnapshots(hashed, entry({ mtimeMs: 2 }))).toEqual({
      violation: null,
      unverified: ['nested/big']
    })
  })
})
