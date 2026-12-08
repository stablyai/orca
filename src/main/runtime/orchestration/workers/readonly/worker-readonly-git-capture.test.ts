// Read-only verification must not misreport: an abbreviation length change, a read-only `git status`
// or a Git-ignored file in a nested repository is no write, and a failed capture is never "no Git".
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  captureReadOnlyGitSnapshot,
  captureWorktreeReadOnlyBaseline,
  compareReadOnlyGitSnapshots,
  parseWorkerReadOnlyStartOptions,
  resolveWorkerReadOnlyGuarantee,
  verifyWorktreeReadOnlyOnDone
} from './worker-readonly-git-snapshot'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', ...args], {
    cwd,
    stdio: 'ignore'
  })
}

function initRepo(dir: string, files: Record<string, string>): string {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-b', 'main')
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(path.join(dir, name), text, 'utf8')
  }
  git(dir, 'add', '.')
  git(dir, 'commit', '-m', 'initial')
  return dir
}

function tempRepo(files: Record<string, string> = { 'tracked.txt': 'v1\n' }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'orca-readonly-capture-'))
  tempDirs.push(dir)
  return initRepo(dir, files)
}

const snapshot = (repo: string) => captureReadOnlyGitSnapshot(repo, { sharedWorktree: false })

async function statusAfter(repo: string, change: () => void): Promise<string> {
  const baseline = await snapshot(repo)
  change()
  const current = await snapshot(repo)
  return compareReadOnlyGitSnapshots({ baseline, current, sessionPolicy: 'enforced' }).status
}

const local = (repo: string) => ({
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: snapshot target lookup reads only path and hostId.
  showManagedTerminalWorkspace: async () => ({ path: repo, hostId: 'local' }) as never
})

describe('read-only git capture', () => {
  it('stays clean when the abbreviated object name length changes between captures', async () => {
    const repo = tempRepo()
    writeFileSync(path.join(repo, 'staged.txt'), 'staged\n', 'utf8')
    git(repo, 'add', 'staged.txt')
    expect(await statusAfter(repo, () => git(repo, 'config', 'core.abbrev', '12'))).toBe('clean')
  })

  it('verifies an untracked nested repository by its own Git state', async () => {
    const repo = tempRepo()
    const nested = initRepo(path.join(repo, 'nested'), {
      '.gitignore': 'cache.log\n',
      'inner.txt': 'v1\n'
    })
    // Racy timestamps make a plain `git status` rewrite the nested index.
    utimesSync(path.join(nested, 'inner.txt'), new Date(0), new Date(0))
    expect(await statusAfter(repo, () => git(nested, 'status', '--porcelain'))).toBe('clean')
    expect(
      await statusAfter(repo, () => writeFileSync(path.join(nested, 'cache.log'), 'x', 'utf8'))
    ).toBe('clean')
    expect(
      await statusAfter(repo, () => writeFileSync(path.join(nested, 'inner.txt'), 'v2\n', 'utf8'))
    ).toBe('violation')
    expect(
      await statusAfter(repo, () => writeFileSync(path.join(nested, 'inner.txt'), 'v3\n', 'utf8'))
    ).toBe('violation')
    expect(
      await statusAfter(repo, () => writeFileSync(path.join(nested, 'new.txt'), 'new\n', 'utf8'))
    ).toBe('violation')
  })

  it('reports a failed capture inside a Git repository as unavailable, never as non-git', async () => {
    const repo = tempRepo()
    writeFileSync(path.join(repo, '.git', 'index'), 'garbage', 'utf8')
    const baseline = await captureWorktreeReadOnlyBaseline(local(repo), 'wt', false)
    expect(baseline).toMatchObject({
      kind: 'unavailable',
      reason: expect.stringContaining('index')
    })
    const stored = JSON.stringify({ readonly: true, readonlyBaseline: baseline })
    expect(parseWorkerReadOnlyStartOptions(stored).baseline).toEqual(baseline)

    const receipt = resolveWorkerReadOnlyGuarantee({
      mode: 'structured',
      agent: 'claude',
      reusesTerminal: false,
      baseline
    })
    expect(receipt).toMatchObject({
      enforcement: 'session_policy_only',
      gitSnapshot: 'unavailable'
    })
    expect(receipt.warning).toContain('capture failed')

    const done = await verifyWorktreeReadOnlyOnDone({
      runtime: local(repo),
      worktreeId: 'wt',
      baseline,
      sessionPolicy: 'enforced'
    })
    expect(done).toMatchObject({ gitCheck: 'unavailable', status: 'unavailable' })
    expect(done.reason).toContain('capture failed')
    expect(done.reason).not.toContain('no Git repository')

    // Git failing before it can even say whether this is a repository proves no folder either.
    const brokenConfig = tempRepo()
    writeFileSync(path.join(brokenConfig, '.git', 'config'), '[core\nbroken', 'utf8')
    expect(await captureWorktreeReadOnlyBaseline(local(brokenConfig), 'wt', false)).toMatchObject({
      kind: 'unavailable',
      reason: expect.stringContaining('config')
    })

    const folder = mkdtempSync(path.join(os.tmpdir(), 'orca-readonly-folder-'))
    tempDirs.push(folder)
    expect(await captureWorktreeReadOnlyBaseline(local(folder), 'folder', false)).toEqual({
      kind: 'non-git'
    })
  })
})
