import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { simulateWslHostDrive } from '../../terminal/launch/wsl-host-drive-test-harness'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const { wslHostDriveMountInfo } =
    await import('../../terminal/launch/wsl-host-drive-test-harness')
  const readFile = (...args: Parameters<typeof actual.readFile>) =>
    args[0] === '/proc/self/mountinfo'
      ? Promise.resolve(wslHostDriveMountInfo.text)
      : actual.readFile(...args)
  return { ...actual, default: { ...actual, readFile }, readFile }
})

import { materializePlainFolderTaskFolder } from './plain-folder-task-folder'
import { runTaskFolderGit } from './task-folder-git'

let sandbox: string
let restore: () => void
beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-drive-task-folder-')))
})
afterEach(async () => {
  restore()
  await rm(sandbox, { recursive: true, force: true })
})

it('never adds a Git worktree in a repo on a WSL host Windows drive', async () => {
  const parent = path.join(sandbox, 'mnt-c', 'work')
  const api = path.join(parent, 'api')
  await mkdir(api, { recursive: true })
  execFileSync('git', ['init', '-b', 'main'], { cwd: api, stdio: 'ignore' })
  execFileSync(
    'git',
    ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-m', 'init'],
    {
      cwd: api,
      stdio: 'ignore'
    }
  )
  restore = simulateWslHostDrive(path.join(sandbox, 'mnt-c'))

  await expect(
    materializePlainFolderTaskFolder({
      plan: {
        projectId: 'p',
        anchor: {
          memberId: 'a',
          displayName: 'work',
          kind: 'folder',
          sourcePath: parent,
          segment: 'work'
        },
        companions: [
          { memberId: 'm', displayName: 'api', kind: 'git', sourcePath: api, segment: 'api' }
        ]
      },
      taskRootPath: path.join(sandbox, 'home', 'task'),
      branchName: 'feat/x'
    })
  ).rejects.toThrow(/Windows drive/)
  const worktrees = execFileSync('git', ['worktree', 'list'], { cwd: api, encoding: 'utf8' })
  expect(worktrees.trim().split('\n')).toHaveLength(1)
})

it('refuses every member worktree add on the drive, including a Git-anchored companion', async () => {
  const repo = path.join(sandbox, 'mnt-c', 'web')
  await mkdir(repo, { recursive: true })
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' })
  restore = simulateWslHostDrive(path.join(sandbox, 'mnt-c'))
  await expect(
    runTaskFolderGit(repo, [
      'worktree',
      'add',
      '-b',
      'x',
      '--end-of-options',
      path.join(sandbox, 'wt')
    ])
  ).rejects.toThrow(/Windows drive/)
  expect(await runTaskFolderGit(repo, ['worktree', 'list'])).not.toContain(path.join(sandbox, 'wt'))
})
