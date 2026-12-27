// Real jj verifies that Orca reports jj's own view of a workspace, including cases where Git's
// status of the same checkout disagrees with it.
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { jjChangeDiffBlocker, jjChangeDiffTarget } from '#shared/jj/jj-change-diff-target'
import { isSupportedJjVersion, parseJjVersion } from '#shared/jj/jj-version'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { getCommitDiff } from '../git/source-control/comparisons/commit-diff'
import { jjExecFileAsync, type JjExecFile } from './jj-exec-file'
import { readJjWorkspaceSnapshot } from './jj-workspace-snapshot-read'
import { readJjWorkspaceState, refreshJjWorkspace } from './jj-workspace-state-read'

const NULL_DEVICE = process.platform === 'win32' ? 'NUL' : '/dev/null'
const ISOLATED_TOOL_ENV: Record<string, string> = {
  GIT_AUTHOR_NAME: 'Orca Test',
  GIT_AUTHOR_EMAIL: 'orca@example.com',
  GIT_COMMITTER_NAME: 'Orca Test',
  GIT_COMMITTER_EMAIL: 'orca@example.com',
  GIT_CONFIG_GLOBAL: NULL_DEVICE,
  GIT_CONFIG_NOSYSTEM: '1',
  JJ_CONFIG: NULL_DEVICE,
  JJ_USER: 'Orca Test',
  JJ_EMAIL: 'orca@example.com'
}

function hasSupportedJj(): boolean {
  try {
    const output = execFileSync('jj', ['--version'], {
      cwd: tmpdir(),
      encoding: 'utf8',
      timeout: 10_000,
      stdio: 'pipe'
    })
    const version = parseJjVersion(output)
    return version !== null && isSupportedJjVersion(version)
  } catch {
    return false
  }
}

function run(command: string, args: string[], cwd: string): string {
  return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: 'pipe', timeout: 30_000 })
}

function operationCount(repoPath: string): number {
  return readdirSync(join(repoPath, '.jj', 'repo', 'op_store', 'operations')).length
}

const request = { gitExec: gitExecFileAsync }
const refreshRequest = { ...request, mayWrite: () => true }

describe.skipIf(!hasSupportedJj())('jj workspace reads with real jj', () => {
  let root: string
  let repo: string

  async function refreshedSnapshot(): Promise<Awaited<ReturnType<typeof readJjWorkspaceSnapshot>>> {
    const state = await refreshJjWorkspace(repo, refreshRequest)
    if (state.kind !== 'jj' || state.read.status !== 'ok') {
      throw new Error(`expected a readable jj workspace, got ${JSON.stringify(state)}`)
    }
    return state.read.snapshot
  }

  beforeEach(() => {
    for (const [key, value] of Object.entries(ISOLATED_TOOL_ENV)) {
      vi.stubEnv(key, value)
    }
    root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-jj-snapshot-')))
    repo = join(root, 'repo')
    mkdirSync(join(repo, 'dir'), { recursive: true })
    run('git', ['init', '-q', '-b', 'main'], repo)
    writeFileSync(join(repo, 'a.txt'), 'one\n')
    writeFileSync(join(repo, 'dir', 'k.txt'), 'keep\n')
    run('git', ['add', '.'], repo)
    run('git', ['commit', '-q', '-m', 'base'], repo)
    run('jj', ['git', 'init', '--colocate'], repo)
    run('jj', ['new', 'main', '-m', 'wip: thing'], repo)
    run('jj', ['bookmark', 'create', 'topic', '-r', '@'], repo)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  it('reads the last snapshot without writing; only a refresh records the disk', async () => {
    writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n')
    rmSync(join(repo, 'dir', 'k.txt'))
    writeFileSync(join(repo, 'new.txt'), 'new\n')
    const operationsBefore = operationCount(repo)

    const stale = await readJjWorkspaceState(repo, request)
    expect(stale).toMatchObject({ kind: 'jj', workspaceName: 'default', read: { status: 'ok' } })
    expect(
      stale.kind === 'jj' && stale.read.status === 'ok' && stale.read.snapshot.changes
    ).toEqual([])
    expect(operationCount(repo)).toBe(operationsBefore)

    expect(await refreshJjWorkspace(repo, refreshRequest)).not.toHaveProperty('read.refreshWarning')
    const fresh = await refreshedSnapshot()
    expect(fresh.changes).toEqual([
      { path: 'a.txt', status: 'modified', sourceType: 'file', targetType: 'file' },
      { path: 'dir/k.txt', status: 'removed', sourceType: 'file', targetType: 'absent' },
      { path: 'new.txt', status: 'added', sourceType: 'absent', targetType: 'file' }
    ])
    expect(fresh.changesTruncated).toBe(false)
    expect(fresh.workingCopy).toMatchObject({
      description: 'wip: thing',
      isEmpty: false,
      hasConflict: false,
      bookmarks: ['topic']
    })
    expect(fresh.parents.map((parent) => parent.description)).toEqual(['base'])
    expect(fresh.workingCopy.parentCommitIds).toEqual([fresh.parents[0].commitId])
  })

  it('shows a jj change through the Git commit diff, pinned to the snapshot', async () => {
    writeFileSync(join(repo, 'a.txt'), 'one\ntwo\n')
    rmSync(join(repo, 'dir', 'k.txt'))
    writeFileSync(join(repo, 'new.txt'), 'new\n')
    const snapshot = await refreshedSnapshot()
    writeFileSync(join(repo, 'a.txt'), 'edited after the snapshot\n')
    const diff = async (path: string): Promise<Awaited<ReturnType<typeof getCommitDiff>>> => {
      const target = jjChangeDiffTarget(
        snapshot,
        snapshot.changes.find((change) => change.path === path)!
      )!
      return getCommitDiff(repo, {
        commitOid: target.commitOid,
        parentOid: target.parentOid,
        filePath: target.entry.path,
        oldPath: target.entry.oldPath
      })
    }

    expect(await diff('a.txt')).toMatchObject({
      originalContent: 'one\n',
      modifiedContent: 'one\ntwo\n'
    })
    expect(await diff('dir/k.txt')).toMatchObject({
      originalContent: 'keep\n',
      modifiedContent: ''
    })
    expect(await diff('new.txt')).toMatchObject({ originalContent: '', modifiedContent: 'new\n' })
  })

  it.skipIf(process.platform === 'win32')(
    'will not show a symlink or a conflicted file as a commit diff',
    async () => {
      symlinkSync('a.txt', join(repo, 'link'))
      const linked = await refreshedSnapshot()
      expect(jjChangeDiffBlocker(linked, linked.changes[0])).toBe('not-regular-file')

      rmSync(join(repo, 'link'))
      writeFileSync(join(repo, 'a.txt'), 'left\n')
      run('jj', ['new', 'main', '-m', 'right'], repo)
      writeFileSync(join(repo, 'a.txt'), 'right\n')
      run('jj', ['rebase', '-r', '@', '-d', 'topic'], repo)
      const conflicted = await refreshedSnapshot()
      expect(conflicted.parents).toHaveLength(1)
      expect(conflicted.changes.map((change) => jjChangeDiffBlocker(conflicted, change))).toEqual([
        'conflict'
      ])
    }
  )

  it('reports a change that Git shows only as staged', async () => {
    writeFileSync(join(repo, 'a.txt'), 'one\nstaged through git\n')
    run('git', ['add', 'a.txt'], repo)
    expect(run('git', ['status', '--porcelain'], repo)).toBe('M  a.txt\n')

    expect((await refreshedSnapshot()).changes.map((change) => change.path)).toEqual(['a.txt'])
  })

  it('passes on what jj could not record during a refresh', async () => {
    vi.stubEnv('JJ_CONFIG', join(root, 'config.toml'))
    writeFileSync(join(root, 'config.toml'), '[snapshot]\nmax-new-file-size = 4\n')
    writeFileSync(join(repo, 'too-big.txt'), 'more than four bytes\n')

    const state = await refreshJjWorkspace(repo, refreshRequest)
    expect(state.kind === 'jj' && state.read.status === 'ok' && state.read).toMatchObject({
      refreshWarning: expect.stringContaining('too-big.txt')
    })
    expect(
      state.kind === 'jj' && state.read.status === 'ok' && state.read.snapshot.changes
    ).toEqual([])
  })

  it('reports conflicts from jj, and their resolution, for a two-parent working copy', async () => {
    writeFileSync(join(repo, 'a.txt'), 'left\n')
    run('jj', ['new', 'main', '-m', 'right'], repo)
    writeFileSync(join(repo, 'a.txt'), 'right\n')
    run('jj', ['new', 'topic', '@'], repo)

    const conflicted = await readJjWorkspaceSnapshot(repo)
    expect(conflicted.parents.map((parent) => parent.description)).toEqual(['wip: thing', 'right'])
    expect(conflicted.workingCopy.hasConflict).toBe(true)
    expect(conflicted.conflictedPaths).toEqual(['a.txt'])

    writeFileSync(join(repo, 'a.txt'), 'resolved\n')
    const resolved = await refreshedSnapshot()
    expect(resolved.workingCopy.hasConflict).toBe(false)
    expect(resolved.conflictedPaths).toEqual([])
    expect(jjChangeDiffBlocker(resolved, resolved.changes[0])).toBe('merge-working-copy')
  })

  it('keeps a verified workspace marked as jj when its snapshot cannot be read', async () => {
    const failingDiff: JjExecFile = (args, options) =>
      args.includes('diff')
        ? Promise.reject(new Error('jj diff exploded'))
        : jjExecFileAsync(args, options)

    expect(await readJjWorkspaceState(repo, { ...request, exec: failingDiff })).toEqual({
      kind: 'jj',
      workspaceName: 'default',
      read: { status: 'error', reason: 'read-failed', message: 'jj diff exploded' }
    })
  })

  it('never answers for a parent workspace when the given root has no .jj', async () => {
    const child = join(repo, 'dir')
    await expect(readJjWorkspaceSnapshot(child)).rejects.toThrow()
    expect(run('jj', ['--no-pager', 'log', '--no-graph', '-r', '@', '-T', '"found"'], child)).toBe(
      'found'
    )
  })

  it('shares one queued refresh between callers and lets one give up without failing the other', async () => {
    writeFileSync(join(repo, 'new.txt'), 'new\n')
    const gaveUp = new AbortController()
    const first = refreshJjWorkspace(repo, refreshRequest)
    const second = refreshJjWorkspace(repo, { ...refreshRequest, signal: gaveUp.signal })
    const third = refreshJjWorkspace(repo, refreshRequest)
    gaveUp.abort()

    await expect(second).rejects.toMatchObject({ name: 'AbortError' })
    const [a, c] = await Promise.all([first, third])
    expect(a).toEqual(c)
    expect(a.kind === 'jj' && a.read.status === 'ok' && a.read.snapshot.changes).toEqual([
      { path: 'new.txt', status: 'added', sourceType: 'absent', targetType: 'file' }
    ])
  })

  it('does not write when the only caller gives up, even at the last check before the write', async () => {
    let snapshots = 0
    const gaveUp = new AbortController()
    const counting: JjExecFile = (args, options) => {
      snapshots += args.includes('snapshot') ? 1 : 0
      return jjExecFileAsync(args, options)
    }
    // `git root` is the classifier's last jj call: cancelling there lands just before the write.
    const cancelsAsPreflightEnds: JjExecFile = (args, options) => {
      if (args.includes('root')) {
        gaveUp.abort()
      }
      return counting(args, options)
    }
    await expect(
      refreshJjWorkspace(repo, {
        ...refreshRequest,
        exec: cancelsAsPreflightEnds,
        signal: gaveUp.signal
      })
    ).rejects.toMatchObject({ name: 'AbortError' })
    await expect(
      refreshJjWorkspace(repo, { ...refreshRequest, exec: counting, signal: gaveUp.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })

    // Queued behind the abandoned one, so by the time it answers that one has finished or been skipped.
    await refreshJjWorkspace(repo, { ...refreshRequest, exec: counting })
    expect(snapshots).toBe(1)
  })

  it('does not write a shared refresh unless every caller still allows jj writes', async () => {
    let snapshots = 0
    const counting: JjExecFile = (args, options) => {
      snapshots += args.includes('snapshot') ? 1 : 0
      return jjExecFileAsync(args, options)
    }
    const allowed = refreshJjWorkspace(repo, { ...refreshRequest, exec: counting })
    const refused = refreshJjWorkspace(repo, { ...request, exec: counting, mayWrite: () => false })
    await expect(allowed).resolves.toEqual({ kind: 'writes-disabled' })
    await expect(refused).resolves.toEqual({ kind: 'writes-disabled' })
    expect(snapshots).toBe(0)
  })

  it('does not write when the host turns jj writes off during the checks before the write', async () => {
    let writesAllowed = true
    let snapshots = 0
    // `git root` is the classifier's last jj call, just before the write.
    const turnsOffAsPreflightEnds: JjExecFile = (args, options) => {
      if (args.includes('root')) {
        writesAllowed = false
      }
      snapshots += args.includes('snapshot') ? 1 : 0
      return jjExecFileAsync(args, options)
    }
    const operationsBefore = operationCount(repo)
    await expect(
      refreshJjWorkspace(repo, {
        ...request,
        exec: turnsOffAsPreflightEnds,
        mayWrite: () => writesAllowed
      })
    ).resolves.toEqual({ kind: 'writes-disabled' })
    expect(snapshots).toBe(0)
    expect(operationCount(repo)).toBe(operationsBefore)
  })

  it('does not write for a queued refresh once the host turns jj writes off', async () => {
    writeFileSync(join(repo, 'queued.txt'), 'queued\n')
    let writesAllowed = true
    let snapshots = 0
    let releaseFirst = (): void => {}
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    // The first refresh holds its snapshot until released, so the second waits in the queue.
    const holdsSnapshot: JjExecFile = async (args, options) => {
      if (args.includes('snapshot')) {
        snapshots += 1
        await firstHeld
      }
      return jjExecFileAsync(args, options)
    }
    const counting: JjExecFile = (args, options) => {
      snapshots += args.includes('snapshot') ? 1 : 0
      return jjExecFileAsync(args, options)
    }
    const first = refreshJjWorkspace(repo, { ...refreshRequest, exec: holdsSnapshot })
    // Real jj runs first to check the workspace, which can take seconds on a loaded machine.
    await vi.waitFor(() => expect(snapshots).toBe(1), { timeout: 15_000 })
    // Asked while the first is writing, so it waits in the queue behind it.
    const second = refreshJjWorkspace(repo, {
      ...request,
      exec: counting,
      mayWrite: () => writesAllowed
    })
    writesAllowed = false
    releaseFirst()

    await expect(first).resolves.toMatchObject({ kind: 'jj' })
    await expect(second).resolves.toEqual({ kind: 'writes-disabled' })
    expect(snapshots).toBe(1)
  })

  it('runs the snapshot in its own process group, so losing a spawn worker keeps the queue held', async () => {
    const snapshotOptions: Parameters<JjExecFile>[1][] = []
    const recording: JjExecFile = (args, options) => {
      if (args.includes('snapshot')) {
        snapshotOptions.push(options)
      }
      return jjExecFileAsync(args, options)
    }

    await refreshJjWorkspace(repo, { ...refreshRequest, exec: recording })

    expect(snapshotOptions).toEqual([expect.objectContaining({ ownedPosixGroup: true })])
  })

  it('runs no jj at all when a Refresh is refused before classification', async () => {
    const calls: string[][] = []
    const counting: JjExecFile = (args, options) => {
      calls.push(args)
      return jjExecFileAsync(args, options)
    }

    await expect(
      refreshJjWorkspace(repo, { ...refreshRequest, exec: counting, mayWrite: () => false })
    ).resolves.toEqual({ kind: 'writes-disabled' })
    await expect(
      refreshJjWorkspace(repo, {
        ...refreshRequest,
        exec: counting,
        stillSelected: async () => false
      })
    ).resolves.toEqual({ kind: 'target-changed' })
    expect(calls).toEqual([])

    // Nothing is held after the refusal, so asking again for a selected workspace records files.
    await expect(
      refreshJjWorkspace(repo, { ...refreshRequest, stillSelected: async () => true })
    ).resolves.toMatchObject({ kind: 'jj', read: { status: 'ok' } })
  })

  it('does not snapshot when jj writes are turned off while the workspace is classified', async () => {
    writeFileSync(join(repo, 'late.txt'), 'late\n')
    let writesAllowed = true
    const snapshots: string[][] = []
    const turnsOffDuringClassification: JjExecFile = (args, options) => {
      if (args.includes('workspace')) {
        writesAllowed = false
      }
      if (args.includes('snapshot')) {
        snapshots.push(args)
      }
      return jjExecFileAsync(args, options)
    }

    await expect(
      refreshJjWorkspace(repo, {
        ...request,
        exec: turnsOffDuringClassification,
        mayWrite: () => writesAllowed
      })
    ).resolves.toEqual({ kind: 'writes-disabled' })
    expect(snapshots).toEqual([])
  })

  it('starts the next refresh only after a timed-out snapshot process has exited', async () => {
    let snapshots = 0
    let secondCalls = 0
    let firstSettled = false
    let exitFirst = (): void => {}
    const firstExited = new Promise<void>((resolve) => {
      exitFirst = resolve
    })
    // The first snapshot times out at once but its process lingers until released.
    const lingers: JjExecFile = async (args, options) => {
      if (firstSettled) {
        secondCalls += 1
      }
      if (!args.includes('snapshot')) {
        return jjExecFileAsync(args, options)
      }
      snapshots += 1
      if (snapshots === 1) {
        void firstExited.then(() => options.onChildTerminated?.())
        throw new Error('Timed out waiting for jj.')
      }
      return jjExecFileAsync(args, options)
    }
    await expect(
      refreshJjWorkspace(repo, { ...refreshRequest, exec: lingers })
    ).resolves.toMatchObject({ kind: 'jj', read: { status: 'error' } })
    firstSettled = true
    const second = refreshJjWorkspace(repo, { ...refreshRequest, exec: lingers })
    try {
      // ast-grep-ignore: test-no-real-time-wait -- proving the next refresh does NOT start needs a bounded wait
      await new Promise((resolve) => setTimeout(resolve, 300))
      // The second refresh has not run a single jj command while the first process lives.
      expect(secondCalls).toBe(0)
    } finally {
      exitFirst()
      await second.catch(() => undefined)
    }
    await expect(second).resolves.toMatchObject({ kind: 'jj', read: { status: 'ok' } })
    expect(snapshots).toBe(2)
  })

  it('refuses to answer for a Git checkout nested inside a jj workspace', async () => {
    const nested = join(repo, 'nested')
    mkdirSync(nested)
    run('git', ['init', '-q', '-b', 'main'], nested)

    const operationsBefore = operationCount(repo)
    expect(await refreshJjWorkspace(nested, refreshRequest)).toEqual({ kind: 'not-jj' })
    expect(operationCount(repo)).toBe(operationsBefore)
  })
})
