import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { readWorkspaceCleanupLocalFileActivity } from './workspace-cleanup-local-file-activity'

const fixtures: string[] = []
const noIgnoredFiles = { count: 0, samplePaths: [], paths: [], complete: true }
afterEach(async () => {
  await Promise.all(fixtures.map((path) => rm(path, { recursive: true, force: true })))
  fixtures.length = 0
})

it('finds a recent edit inside an old checkout and refuses to age an untracked nested repository', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-cleanup-activity-'))
  fixtures.push(root)
  await gitExecFileAsync(['init'], { cwd: root })
  await writeFile(join(root, 'tracked.txt'), 'original')
  await writeFile(join(root, '.gitignore'), '.env\n')
  await gitExecFileAsync(['add', 'tracked.txt', '.gitignore'], { cwd: root })
  await gitExecFileAsync(
    [
      '-c',
      'user.name=Cleanup fixture',
      '-c',
      'user.email=cleanup@example.invalid',
      'commit',
      '-m',
      'initial'
    ],
    { cwd: root }
  )
  const old = new Date('2026-01-01T00:00:00Z')
  const fresh = new Date(Date.now() + 86_400_000)
  await writeFile(join(root, 'tracked.txt'), 'fresh local edit')
  await utimes(join(root, 'tracked.txt'), fresh, fresh)
  await utimes(root, old, old)
  const activity = await readWorkspaceCleanupLocalFileActivity(root, noIgnoredFiles)
  expect(activity).not.toBeNull()
  expect(activity).toBeGreaterThanOrEqual(fresh.getTime())

  await gitExecFileAsync(['checkout', '--', 'tracked.txt'], { cwd: root })
  await writeFile(join(root, '.env'), 'LOCAL_ONLY=example')
  await utimes(join(root, '.env'), fresh, fresh)
  expect(await readWorkspaceCleanupLocalFileActivity(root, noIgnoredFiles)).toBeLessThan(
    fresh.getTime()
  )
  expect(
    await readWorkspaceCleanupLocalFileActivity(root, {
      count: 1,
      samplePaths: ['.env'],
      paths: ['.env'],
      complete: true
    })
  ).toBeGreaterThanOrEqual(fresh.getTime())

  const incompleteIgnoredFiles = { count: 201, samplePaths: ['.env'], complete: false }
  expect(await readWorkspaceCleanupLocalFileActivity(root, incompleteIgnoredFiles)).toBeNull()
  expect(
    await readWorkspaceCleanupLocalFileActivity(
      root,
      incompleteIgnoredFiles,
      undefined,
      'uncommitted'
    )
  ).toBeLessThan(fresh.getTime())
  await writeFile(join(root, 'tracked.txt'), 'another recent edit')
  await utimes(join(root, 'tracked.txt'), fresh, fresh)
  expect(
    await readWorkspaceCleanupLocalFileActivity(
      root,
      incompleteIgnoredFiles,
      undefined,
      'uncommitted'
    )
  ).toBeGreaterThanOrEqual(fresh.getTime())

  const nested = join(root, 'nested')
  await mkdir(nested)
  await gitExecFileAsync(['init'], { cwd: nested })
  await writeFile(join(nested, 'only-copy.txt'), 'local work in another repository')
  expect(await readWorkspaceCleanupLocalFileActivity(root, noIgnoredFiles)).toBeNull()
})

it('keeps recent committed edits after they disappear from status in an old linked checkout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-cleanup-committed-activity-'))
  fixtures.push(root)
  const checkout = join(root, 'checkout')
  const git = (cwd: string, args: string[], env?: NodeJS.ProcessEnv) =>
    gitExecFileAsync(args, { cwd, env })
  await git(root, ['init'])
  await writeFile(join(root, 'tracked.txt'), 'original')
  await git(root, ['add', 'tracked.txt'])
  const commit = [
    '-c',
    'user.name=Cleanup',
    '-c',
    'user.email=cleanup@example.invalid',
    'commit',
    '-m',
    'edit'
  ]
  await git(root, commit)
  await git(root, ['worktree', 'add', '-b', 'abandoned', checkout])
  const fresh = new Date(Date.now() + 60 * 86_400_000)
  await writeFile(join(checkout, 'tracked.txt'), 'recent committed edit')
  await git(checkout, ['add', 'tracked.txt'])
  await git(checkout, commit, {
    GIT_AUTHOR_DATE: fresh.toISOString(),
    GIT_COMMITTER_DATE: fresh.toISOString()
  })
  const old = new Date('2026-01-01T00:00:00Z')
  await utimes(checkout, old, old)
  expect((await git(checkout, ['status', '--porcelain'])).stdout).toBe('')
  expect(
    await readWorkspaceCleanupLocalFileActivity(checkout, noIgnoredFiles)
  ).toBeGreaterThanOrEqual(Math.floor(fresh.getTime() / 1000) * 1000)
})
