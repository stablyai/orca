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
  const beforeEdit = Date.now()
  await writeFile(join(root, 'tracked.txt'), 'fresh local edit')
  await utimes(root, old, old)
  const activity = await readWorkspaceCleanupLocalFileActivity(root, noIgnoredFiles)
  expect(activity).not.toBeNull()
  expect(activity).toBeGreaterThanOrEqual(beforeEdit - 1000)

  await gitExecFileAsync(['checkout', '--', 'tracked.txt'], { cwd: root })
  const beforeConfigEdit = Date.now()
  await writeFile(join(root, '.env'), 'LOCAL_ONLY=example')
  expect(await readWorkspaceCleanupLocalFileActivity(root, noIgnoredFiles)).toBe(0)
  expect(
    await readWorkspaceCleanupLocalFileActivity(root, {
      count: 1,
      samplePaths: ['.env'],
      paths: ['.env'],
      complete: true
    })
  ).toBeGreaterThanOrEqual(beforeConfigEdit - 1000)

  const nested = join(root, 'nested')
  await mkdir(nested)
  await gitExecFileAsync(['init'], { cwd: nested })
  await writeFile(join(nested, 'only-copy.txt'), 'local work in another repository')
  expect(await readWorkspaceCleanupLocalFileActivity(root, noIgnoredFiles)).toBeNull()
})
