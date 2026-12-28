import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applySnapshot,
  captureWorktree,
  findRestoredWorktree,
  prepareRestoreBranch,
  type PackedRepo
} from './session-archive-git'
import { bundleCapture, whyWorktreeCannotMove } from './session-archive-bundle'
import { heldCommits, shareBases } from '../../transfer/worker-transfer-git'
import { SESSION_ARCHIVE_MANIFEST_FILE } from './session-archive-manifest'
import { beginTurn, checksumTurnFiles, commitTurn, readLatestTurn } from './session-archive-store'

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com'
}
const roots: string[] = []

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' }).trim()
}

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-session-archive-'))
  roots.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('session archive', () => {
  it('carries unpushed commits and uncommitted work to a fresh clone, leaving secrets behind', async () => {
    const root = scratch()
    git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
    const source = join(root, 'source')
    git(root, 'clone', '-q', join(root, 'origin.git'), source)
    writeFileSync(join(source, 'kept.txt'), 'base\n')
    writeFileSync(join(source, 'gone.txt'), 'base\n')
    git(source, 'add', '.')
    git(source, 'commit', '-qm', 'base')
    git(source, 'push', '-q', 'origin', 'HEAD:main')
    git(source, 'checkout', '-qb', 'feature')
    writeFileSync(join(source, 'committed.txt'), 'unpushed\n')
    git(source, 'add', '.')
    git(source, 'commit', '-qm', 'unpushed')
    appendFileSync(join(source, 'kept.txt'), 'edited\n')
    git(source, 'rm', '-q', 'gone.txt')
    writeFileSync(join(source, 'new.txt'), 'untracked\n')
    writeFileSync(join(source, '.env'), 'TOKEN=secret\n')
    // Staged, executable in the index only: a filesystem without the bit cannot tell it again.
    writeFileSync(join(source, 'run.sh'), 'echo hi\n')
    git(source, 'add', 'run.sh')
    git(source, 'update-index', '--chmod=+x', 'run.sh')
    writeFileSync(join(source, 'run.sh'), 'echo hi\necho again\n')
    const statusBefore = git(source, 'status', '--porcelain')

    const dispatchDir = join(root, 'archive', 'task_1', 'ctx_1')
    const staging = await beginTurn(dispatchDir)
    const repo = await bundleCapture(
      source,
      staging,
      await captureWorktree(source, staging, 'origin/main'),
      null
    )
    writeFileSync(
      join(staging, SESSION_ARCHIVE_MANIFEST_FILE),
      JSON.stringify(manifestFor(repo, await checksumTurnFiles(staging)))
    )
    await commitTurn(dispatchDir, staging, 1)
    // Packing leaves the source exactly as it was.
    expect(git(source, 'status', '--porcelain')).toBe(statusBefore)

    const latest = await readLatestTurn(dispatchDir)
    expect(latest).not.toBeNull()
    const target = join(root, 'target')
    git(root, 'clone', '-q', join(root, 'origin.git'), target)
    // A branch of the same name already here: the restore takes a free name beside it.
    git(target, 'branch', 'feature', 'origin/main')
    const branch = await prepareRestoreBranch(target, latest!.dir, latest!.manifest.repo, 'x')
    expect(branch).toBe('feature-resumed-1')
    git(target, 'checkout', '-q', branch)
    await applySnapshot(target, latest!.manifest.repo)

    expect(git(target, 'rev-parse', 'HEAD')).toBe(repo.head)
    // Staged stays staged, unstaged unstaged, with the index's modes; the secret stays behind.
    expect(git(target, 'status', '--porcelain')).toBe(
      statusBefore
        .split('\n')
        .filter((line) => !line.endsWith('.env'))
        .join('\n')
    )
    expect(git(target, 'ls-files', '-s', 'run.sh')).toMatch(/^100755 /)
    expect(readFileSync(join(target, 'kept.txt'), 'utf8')).toBe('base\nedited\n')
    expect(readFileSync(join(target, 'new.txt'), 'utf8')).toBe('untracked\n')
    expect(existsSync(join(target, 'gone.txt'))).toBe(false)
    expect(existsSync(join(target, '.env'))).toBe(false)
    expect(latest!.manifest.repo.excluded).toContain('.env')
    // A resend reuses only a worktree holding this archive's work, never one kept with other edits.
    expect(await findRestoredWorktree(target, 'target', latest!.manifest.repo)).toMatchObject({
      branch,
      applied: true
    })
    writeFileSync(join(target, 'kept.txt'), 'older\n')
    expect(await findRestoredWorktree(target, 'target', latest!.manifest.repo)).toBeNull()
    writeFileSync(join(target, 'kept.txt'), 'base\nedited\n')
    // Moved on again from the restored branch: one counter, never feature-resumed-1-resumed-1.
    const movedAgain = { ...latest!.manifest.repo, branch }
    expect(await prepareRestoreBranch(target, latest!.dir, movedAgain, 'x')).toBe(
      'feature-resumed-2'
    )
  })

  it('refuses a Windows target before anything stops when a carried path cannot exist there', async () => {
    const source = scratch()
    git(source, 'init', '-q', '-b', 'main')
    git(source, 'commit', '-q', '--allow-empty', '-m', 'base')
    writeFileSync(join(source, 'run 12:00.log'), 'log\n')
    writeFileSync(join(source, 'notes.txt'), 'fine\n')

    expect(await whyWorktreeCannotMove(source, null, null, 'linux')).toBeNull()
    expect(await whyWorktreeCannotMove(source, null, null, 'win32')).toContain('"run 12:00.log"')
    renameSync(join(source, 'run 12:00.log'), join(source, 'run 12-00.log'))
    // A later try captures anew: the renamed file passes.
    expect(await whyWorktreeCannotMove(source, null, null, 'win32')).toBeNull()
  })

  it('leaves out of a move bundle only what the target confirmed it holds or fetched', async () => {
    const root = scratch()
    git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
    const source = join(root, 'source')
    git(root, 'clone', '-q', join(root, 'origin.git'), source)
    git(source, 'commit', '-q', '--allow-empty', '-m', 'base')
    git(source, 'push', '-q', 'origin', 'HEAD:main')
    // Cloned before the branch was pushed: the target holds it only once it fetches.
    git(root, 'clone', '-q', join(root, 'origin.git'), join(root, 'target'))
    git(source, 'checkout', '-qb', 'feature')
    writeFileSync(join(source, 'pushed.txt'), 'pushed\n')
    git(source, 'add', '.')
    git(source, 'commit', '-qm', 'pushed')
    git(source, 'push', '-q', 'origin', 'feature')
    const head = git(source, 'rev-parse', 'HEAD')
    const movedTo = async (name: string) => {
      const target = join(root, name)
      const staging = scratch()
      const basis = await heldCommits(target, await shareBases(source, null), { fetch: true })
      const repo = await bundleCapture(
        source,
        staging,
        await captureWorktree(source, staging, null),
        basis
      )
      expect(git(target, 'rev-parse', await prepareRestoreBranch(target, staging, repo, 'x'))).toBe(
        head
      )
      return repo.bundled
    }

    // The target fetched the branch from its own (local-path) remote: nothing to bundle.
    expect(await movedTo('target')).toBe(false)
    // Deleted on the remote, still tracked by the source: the target cannot fetch it, so it is bundled.
    git(root, '--git-dir=origin.git', 'branch', '-D', 'feature')
    git(root, '--git-dir=origin.git', 'gc', '-q', '--prune=now')
    git(root, 'clone', '-q', join(root, 'origin.git'), join(root, 'fresh'))
    expect(await movedTo('fresh')).toBe(true)
  })

  it('bundles a pushed branch the remote has since deleted when nothing was confirmed', async () => {
    const root = scratch()
    git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
    const source = join(root, 'source')
    git(root, 'clone', '-q', join(root, 'origin.git'), source)
    git(source, 'commit', '-q', '--allow-empty', '-m', 'base')
    git(source, 'push', '-q', 'origin', 'HEAD:main')
    git(source, 'remote', 'set-head', 'origin', 'main')
    git(source, 'checkout', '-qb', 'feature')
    git(source, 'commit', '-q', '--allow-empty', '-m', 'pushed')
    git(source, 'push', '-q', '-u', 'origin', 'feature')
    // The source still tracks origin/feature; the remote no longer has it.
    git(root, '--git-dir=origin.git', 'branch', '-D', 'feature')
    git(root, '--git-dir=origin.git', 'gc', '-q', '--prune=now')
    const target = join(root, 'target')
    git(root, 'clone', '-q', join(root, 'origin.git'), target)

    const staging = scratch()
    const repo = await bundleCapture(
      source,
      staging,
      await captureWorktree(source, staging, null),
      null
    )
    expect(git(target, 'rev-parse', await prepareRestoreBranch(target, staging, repo, 'x'))).toBe(
      git(source, 'rev-parse', 'HEAD')
    )
  })

  it('never reads a turn whose files no longer match their checksums', async () => {
    const root = scratch()
    const dispatchDir = join(root, 'task_1', 'ctx_1')
    const staging = await beginTurn(dispatchDir)
    writeFileSync(join(staging, 'repo.bundle'), 'bundle')
    const files = await checksumTurnFiles(staging)
    writeFileSync(
      join(staging, SESSION_ARCHIVE_MANIFEST_FILE),
      JSON.stringify(manifestFor(emptyRepo(), files))
    )
    const dir = await commitTurn(dispatchDir, staging, 1)
    writeFileSync(join(dir, 'repo.bundle'), 'tampered')
    expect(await readLatestTurn(dispatchDir)).toBeNull()
  })
})

function emptyRepo(): PackedRepo {
  return {
    branch: null,
    head: 'a'.repeat(40),
    base: { ref: null, sha: null },
    snapshot: null,
    tree: 'b'.repeat(40),
    bundled: false,
    excluded: [],
    uncarried: []
  }
}

function manifestFor(repo: PackedRepo, files: unknown[]) {
  return {
    version: 1,
    rootId: 'root',
    taskId: 'task_1',
    dispatchId: 'ctx_1',
    generation: 0,
    turn: 1,
    packedAt: new Date(0).toISOString(),
    launch: { agent: 'claude', model: null, effort: null, accountRef: null },
    providerSessionId: 'session',
    providerSessionKey: 'session_id',
    cwd: '/work',
    repoSelector: null,
    repo,
    transcript: { root: 'claude-projects', files: [], digest: 'c'.repeat(64) },
    unsentMail: [],
    files
  }
}
