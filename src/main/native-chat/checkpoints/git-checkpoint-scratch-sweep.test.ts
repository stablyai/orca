import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureGitCheckpoint } from './git-checkpoint-capture'
import {
  CHECKPOINT_GIT_TIMEOUT_MAX_MS,
  CHECKPOINT_GIT_TIMEOUT_MIN_MS,
  DEFAULT_CHECKPOINT_GIT_TIMEOUT_MS,
  resolveCheckpointGitTimeoutMs
} from './git-checkpoint-env'
import {
  SCRATCH_SWEEP_INTERVAL_MS,
  STALE_CHECKPOINT_SCRATCH_AGE_MS,
  sweepStaleCheckpointScratch,
  trackActiveCheckpointScratchToken
} from './git-checkpoint-scratch-sweep'

const tempDirs: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

async function createTempGitRepo(): Promise<{ repo: string; gitDir: string }> {
  const repo = await mkdtemp(path.join(tmpdir(), 'orca-ckpt-sweep-'))
  tempDirs.push(repo)
  const git = (args: string[]) =>
    execFileSync('git', args, {
      cwd: repo,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com'
      },
      stdio: 'ignore'
    })
  git(['init', '-b', 'main'])
  await writeFile(path.join(repo, 'file.txt'), 'initial\n', 'utf8')
  git(['add', 'file.txt'])
  git(['commit', '-m', 'init'])
  return { repo, gitDir: path.join(repo, '.git') }
}

describe('stale checkpoint scratch sweep', () => {
  it('sweeps stale orca-checkpoint-index locks and temp objdirs during capture while preserving fresh, backdated-live, active-token, and git files', async () => {
    const { repo, gitDir } = await createTempGitRepo()
    // Dirty the working tree so captureGitCheckpoint runs captureOnce instead of the clean-HEAD fast path.
    await writeFile(path.join(repo, 'file.txt'), 'modified\n', 'utf8')

    const staleLock = path.join(
      gitDir,
      'orca-checkpoint-index-11111111-1111-4111-8111-111111111111.lock'
    )
    const staleIndex = path.join(
      gitDir,
      'orca-checkpoint-index-11111111-1111-4111-8111-111111111111'
    )
    const staleKeep = path.join(
      gitDir,
      'orca-checkpoint-index-11111111-1111-4111-8111-111111111111.keep'
    )
    const staleRestoreLock = path.join(
      gitDir,
      'orca-restore-index-22222222-2222-4222-8222-222222222222.lock'
    )
    const staleObjdir = path.join(gitDir, 'objects', 'tmp_objdir-orca-checkpoint-stale1')
    const activeToken = '77777777-7777-4777-8777-777777777777'
    const activeTokenIndex = path.join(gitDir, `orca-checkpoint-index-${activeToken}`)
    const userIndexLock = path.join(gitDir, 'index.lock')
    const indexCacheDir = path.join(gitDir, 'orca-checkpoint-indexes')

    await writeFile(staleLock, '')
    await writeFile(staleIndex, '')
    await writeFile(staleKeep, '')
    await writeFile(staleRestoreLock, '')
    await mkdir(staleObjdir, { recursive: true })
    await writeFile(path.join(staleObjdir, 'marker'), 'x')
    await writeFile(activeTokenIndex, '')
    await writeFile(userIndexLock, '')
    await mkdir(indexCacheDir, { recursive: true })

    // Advance only Date.now() past the stale threshold so the files created above have genuinely
    // aged mtime/ctime/birthtime while active-token protection is exercised end-to-end.
    const futureNow = Date.now() + STALE_CHECKPOINT_SCRATCH_AGE_MS + 60_000
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(futureNow)

    // Register an active token to verify in-process sibling ownership protects even long-lived scratch files.
    const releaseActive = trackActiveCheckpointScratchToken(activeToken)
    try {
      await captureGitCheckpoint({ cwd: repo }, 'refs/orca/checkpoints/test-scope/turn-1')
    } finally {
      releaseActive()
    }

    expect(existsSync(staleLock)).toBe(false)
    expect(existsSync(staleIndex)).toBe(false)
    expect(existsSync(staleKeep)).toBe(false)
    expect(existsSync(staleRestoreLock)).toBe(false)
    expect(existsSync(staleObjdir)).toBe(false)
    expect(existsSync(activeTokenIndex)).toBe(true)
    expect(existsSync(userIndexLock)).toBe(true)
    expect(existsSync(indexCacheDir)).toBe(true)
  })

  it('never sweeps a freshly created scratch index whose mtime was backdated to match .git/index', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'orca-ckpt-sweep-backdated-'))
    tempDirs.push(dir)

    // Mirrors seedFromUserIndex/claimCaptureIndex preserving racy-git mtime on a brand-new scratch index.
    const backdatedLiveIndex = path.join(
      dir,
      'orca-checkpoint-index-88888888-8888-4888-8888-888888888888'
    )
    await writeFile(backdatedLiveIndex, '')
    const dayOld = new Date(Date.now() - 24 * 60 * 60_000)
    await utimes(backdatedLiveIndex, dayOld, dayOld)

    expect(await sweepStaleCheckpointScratch(dir, { force: true })).toBe(0)
    expect(existsSync(backdatedLiveIndex)).toBe(true)
  })

  it('throttles repeated sweeps until the interval elapses and sweeps released tokens afterward', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'orca-ckpt-sweep-throttle-'))
    tempDirs.push(dir)

    const firstStale = path.join(
      dir,
      'orca-checkpoint-index-55555555-5555-4555-8555-555555555555.lock'
    )
    await writeFile(firstStale, '')

    const staleAt = Date.now() + STALE_CHECKPOINT_SCRATCH_AGE_MS + 60_000
    expect(await sweepStaleCheckpointScratch(dir, { now: staleAt })).toBe(1)
    expect(existsSync(firstStale)).toBe(false)

    const secondStale = path.join(
      dir,
      'orca-checkpoint-index-66666666-6666-4666-8666-666666666666.lock'
    )
    await writeFile(secondStale, '')

    // Throttled within the interval.
    expect(await sweepStaleCheckpointScratch(dir, { now: staleAt + 1_000 })).toBe(0)
    expect(existsSync(secondStale)).toBe(true)

    // Runs again once the sweep interval elapses and secondStale is old enough.
    expect(
      await sweepStaleCheckpointScratch(dir, {
        now: staleAt + SCRATCH_SWEEP_INTERVAL_MS + STALE_CHECKPOINT_SCRATCH_AGE_MS + 60_000
      })
    ).toBe(1)
    expect(existsSync(secondStale)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'never follows or removes symlinks matching scratch naming patterns',
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'orca-ckpt-sweep-symlink-'))
      tempDirs.push(dir)
      const objectsDir = path.join(dir, 'objects')
      await mkdir(objectsDir, { recursive: true })

      const outsideTarget = path.join(dir, 'outside-dir')
      await mkdir(outsideTarget, { recursive: true })
      const outsideFile = path.join(outsideTarget, 'keep.txt')
      await writeFile(outsideFile, 'precious', 'utf8')

      const symlinkFile = path.join(
        dir,
        'orca-checkpoint-index-44444444-4444-4444-8444-444444444444.lock'
      )
      const symlinkObjdir = path.join(objectsDir, 'tmp_objdir-orca-checkpoint-sym')
      await symlink(outsideFile, symlinkFile)
      await symlink(outsideTarget, symlinkObjdir)

      const staleAt = Date.now() + STALE_CHECKPOINT_SCRATCH_AGE_MS + 60_000
      expect(await sweepStaleCheckpointScratch(dir, { now: staleAt })).toBe(0)
      expect(existsSync(outsideFile)).toBe(true)
      expect(existsSync(symlinkFile)).toBe(true)
      expect(existsSync(symlinkObjdir)).toBe(true)
    }
  )
})

describe('checkpoint git command timeout resolution', () => {
  it('enforces a hard default timeout when omitted and clamps ORCA_CHECKPOINT_GIT_TIMEOUT_MS', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    expect(resolveCheckpointGitTimeoutMs(undefined, {})).toBe(DEFAULT_CHECKPOINT_GIT_TIMEOUT_MS)
    expect(resolveCheckpointGitTimeoutMs(5_000, { ORCA_CHECKPOINT_GIT_TIMEOUT_MS: '60000' })).toBe(
      5_000
    )
    expect(
      resolveCheckpointGitTimeoutMs(undefined, { ORCA_CHECKPOINT_GIT_TIMEOUT_MS: '45000' })
    ).toBe(45_000)
    expect(
      resolveCheckpointGitTimeoutMs(undefined, { ORCA_CHECKPOINT_GIT_TIMEOUT_MS: '100' })
    ).toBe(CHECKPOINT_GIT_TIMEOUT_MIN_MS)
    expect(
      resolveCheckpointGitTimeoutMs(undefined, { ORCA_CHECKPOINT_GIT_TIMEOUT_MS: '99999999' })
    ).toBe(CHECKPOINT_GIT_TIMEOUT_MAX_MS)
    expect(
      resolveCheckpointGitTimeoutMs(undefined, { ORCA_CHECKPOINT_GIT_TIMEOUT_MS: 'bogus' })
    ).toBe(DEFAULT_CHECKPOINT_GIT_TIMEOUT_MS)
    expect(warn).toHaveBeenCalledTimes(3)
  })
})
