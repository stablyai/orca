// A Task Folder status poll is no user act: a member in a stopped WSL distro reports the refusal
// without Git or a 9P touch. The user's commit may start it, and the next poll then reads (E9).
import type * as FsPromises from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../../wsl/discovery/wsl-background-distro-gate'

// Any Git run in the distro boots it, as a 9P touch would.
const fake = vi.hoisted((): { touched: string[]; spawned: string[]; running: boolean } => ({
  touched: [],
  spawned: [],
  running: false
}))

vi.mock('../../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => (fake.running ? 'running' : 'stopped')
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  // The share answers as a checkout once reached; each touch is recorded.
  const dir = { isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false }
  const record =
    <R>(call: (target: string) => R, onShare: (target: string) => unknown) =>
    (target: string) => {
      fake.touched.push(String(target))
      return String(target).includes('wsl.localhost')
        ? Promise.resolve(onShare(target))
        : call(target)
    }
  const wrapped = {
    ...actual,
    lstat: record(actual.lstat, () => dir),
    realpath: record(actual.realpath, (target) => target),
    stat: record(actual.stat, () => dir)
  }
  return { ...wrapped, default: wrapped }
})
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runProcess: async (options: { cwd: string }) => {
    fake.spawned.push(options.cwd)
    return { code: 0, stdout: '', stderr: '', stdoutTruncated: false }
  }
}))
vi.mock('../task-folder/reviewed-member-action', () => ({
  prepareReviewedCommit: async () => false,
  assertMemberIdentity: async () => {},
  reviewedStatus: async () => ({ branch: 'main' })
}))
vi.mock('../task-folder/task-folder-git', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runTaskFolderGit: async () => {
    fake.running = true
    return 'abc123'
  }
}))

import { resetWslStoppedDistroHoldsForTests } from '../../../wsl/filesystem/wsl-stopped-distro-hold'
import { collectMultiRepoWorkspaceStatus } from './multi-repo-status-aggregator'
import { commitCompanionMember } from '../task-folder/project-worktree-companion-actions'

const platform = process.platform
const member = '\\\\wsl.localhost\\Ubuntu\\home\\me\\api'

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  resetWslStoppedDistroHoldsForTests()
  fake.running = false
  fake.touched = []
  fake.spawned = []
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

const poll = () =>
  collectMultiRepoWorkspaceStatus({
    workspaceRoot: 'C:\\tasks\\fix',
    explicitMembers: [
      {
        memberId: 'api',
        displayName: 'api',
        kind: 'git',
        sourcePath: member,
        checkoutPath: member,
        relativePath: 'api'
      }
    ],
    discoverNested: false
  })

it('reports a member in a stopped distro without Git or a touch of its share', async () => {
  const status = await poll()
  expect(status.repositories[0]?.error).toMatch(/is not running/)
  expect(fake.touched.filter((target) => target.includes('wsl.localhost'))).toEqual([])
  expect(fake.spawned.filter((cwd) => cwd === member)).toEqual([])
})

it("lets the user's commit start the member's distro, so the next poll reads it", async () => {
  const store = {
    getWorktreeMetaForHost: () => ({
      taskFolderRoot: 'C:\\tasks\\fix',
      taskFolderMembers: [
        {
          memberId: 'api',
          displayName: 'api',
          kind: 'git' as const,
          sourcePath: member,
          checkoutPath: member,
          relativePath: 'api'
        }
      ]
    })
  }
  // A poll found the distro stopped and holds that answer.
  await poll()
  await expect(
    commitCompanionMember({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the member lookup reads only host-qualified meta.
      store: store as never,
      worktreeId: 'folder::fix',
      memberRootPath: member,
      message: 'fix'
    })
  ).resolves.toMatchObject({ commitHash: 'abc123' })
  await poll()
  expect(fake.spawned.filter((cwd) => cwd === member)).toEqual([member])
})
