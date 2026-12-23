// A Task Folder status poll is no user act: a member in a stopped WSL distro reports the refusal
// without Git or a 9P touch. The user's commit may start it, and the next poll then reads (E9).
import type * as FsPromises from 'node:fs/promises'
import type * as NodePath from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroGate from '../../../wsl/discovery/wsl-background-distro-gate'
import type * as Aggregator from './multi-repo-status-aggregator'
import type { CollectMultiRepoStatusOptions } from './multi-repo-status-aggregator'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'

// Any Git run in the distro boots it, as a 9P touch would.
const fake = vi.hoisted(
  (): {
    touched: string[]
    spawned: string[]
    running: boolean
    beforeCollect: () => void
  } => ({ touched: [], spawned: [], running: false, beforeCollect: () => {} })
)

vi.mock('../../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: async () => (fake.running ? 'running' : 'stopped')
}))

// The roots are Windows paths, so containment runs as it does on Windows.
vi.mock('node:path', async (importOriginal) => {
  const { win32 } = await importOriginal<typeof NodePath>()
  return { ...win32, default: win32 }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  // The share and the Windows task folder answer as checkouts once reached; each touch is recorded.
  const dir = { isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false }
  const record =
    <R>(call: (target: string) => R, onShare: (target: string) => unknown) =>
    (target: string) => {
      fake.touched.push(String(target))
      return String(target).includes('wsl.localhost') || String(target).startsWith('C:\\')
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
  reviewedStatus: async () => ({ branch: 'main', headOid: 'a'.repeat(40) })
}))
vi.mock('../task-folder/task-folder-git', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runTaskFolderGit: async (_cwd: string, args: string[]) => {
    fake.running = true
    return args.includes('--symbolic-full-name') ? 'refs/heads/main' : 'abc123'
  }
}))
vi.mock('../../../ipc/filesystem/access/filesystem-allowed-roots', () => ({
  getAllowedRoots: async () => [
    'C:\\tasks',
    '\\\\wsl.localhost\\Ubuntu\\home\\me',
    '\\\\wsl.localhost\\Kali\\home\\me'
  ]
}))
// The collector runs after the caller authorized its members; a test may start the distro in between.
vi.mock('./multi-repo-status-aggregator', async (importOriginal) => {
  const actual = await importOriginal<typeof Aggregator>()
  return {
    ...actual,
    collectMultiRepoWorkspaceStatus: (options: CollectMultiRepoStatusOptions) => {
      fake.beforeCollect()
      return actual.collectMultiRepoWorkspaceStatus(options)
    }
  }
})

import { resetWslStoppedDistroHoldsForTests } from '../../../wsl/filesystem/wsl-stopped-distro-hold'
import {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots
} from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import { collectMultiRepoWorkspaceStatus } from './multi-repo-status-aggregator'
import { collectAuthorizedMultiRepoStatus } from './task-folder-workspace-status'
import {
  commitCompanionMember,
  pushCompanionMember
} from '../task-folder/project-worktree-companion-actions'
import { GIT_TASK_FOLDER_METHODS } from '../../rpc/methods/source-control/git/git-task-folder-methods'

const platform = process.platform
const member = '\\\\wsl.localhost\\Ubuntu\\home\\me\\api'

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  resetWslStoppedDistroHoldsForTests()
  fake.running = false
  fake.touched = []
  fake.spawned = []
  fake.beforeCollect = () => {}
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
})

const checkout = (checkoutPath: string): TaskFolderMemberCheckout => ({
  memberId: 'api',
  displayName: 'api',
  kind: 'git',
  sourcePath: checkoutPath,
  checkoutPath,
  relativePath: 'api'
})

const poll = (memberPath = member) =>
  collectMultiRepoWorkspaceStatus({
    workspaceRoot: 'C:\\tasks\\fix',
    explicitMembers: [checkout(memberPath)],
    discoverNested: false
  })

const storeWith = (memberPath: string) => ({
  getWorktreeMetaForHost: () => ({
    taskFolderRoot: 'C:\\tasks\\fix',
    taskFolderMembers: [checkout(memberPath)]
  })
})

const authorizedPoll = (memberPath = member) =>
  collectAuthorizedMultiRepoStatus(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the status read uses only host-qualified meta and allowed roots, both stubbed.
    storeWith(memberPath) as never,
    { worktreeId: 'folder::fix', workspaceRoot: 'C:\\tasks\\fix', discoverNested: false }
  )
const shareTouches = () => fake.touched.filter((target) => target.includes('wsl.localhost'))

it('reports a member in a stopped distro without Git or a touch of its share', async () => {
  const status = await poll()
  expect(status.repositories[0]?.error).toMatch(/is not running/)
  expect(fake.touched.filter((target) => target.includes('wsl.localhost'))).toEqual([])
  expect(fake.spawned.filter((cwd) => cwd === member)).toEqual([])
})

it("lets the user's commit start the member's distro, so the next poll reads it", async () => {
  const store = storeWith(member)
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
  const next = await poll()
  expect(next.repositories[0]?.statusToken).toBeTruthy()
})

it('reports a stopped member as a row, touching neither its share nor the allowed WSL root', async () => {
  const status = await authorizedPoll()
  expect(status.repositories.map((repo) => [repo.memberId, repo.error])).toEqual([
    ['api', expect.stringMatching(/is not running/)]
  ])
  expect(shareTouches()).toEqual([])
  expect(fake.spawned).toEqual([])
})

it('drops a stopped member outside the allowed roots', async () => {
  const status = await authorizedPoll('\\\\wsl.localhost\\Ubuntu\\srv\\api')
  expect(status.repositories).toEqual([])
  expect(shareTouches()).toEqual([])
})

it('keeps the stopped verdict when the distro starts mid-poll', async () => {
  fake.beforeCollect = () => {
    fake.running = true
    resetWslStoppedDistroHoldsForTests()
  }
  const status = await authorizedPoll()
  expect(status.repositories[0]?.error).toMatch(/is not running/)
  expect(shareTouches()).toEqual([])
  expect(fake.spawned).toEqual([])
})

it('refuses a folder workspace in a stopped distro before touching it', async () => {
  await expect(
    collectAuthorizedMultiRepoStatus(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a plain folder status reads only the stubbed allowed roots.
      {} as never,
      { workspaceRoot: `${member}\\..`, discoverNested: false }
    )
  ).rejects.toThrow(/is not running/)
  expect(shareTouches()).toEqual([])
})

it("lets the user's push start the member's distro, so the next poll reads it", async () => {
  // Its own distro: the commit test above woke Ubuntu, and a just-woken distro's stop is not held.
  const debianMember = '\\\\wsl.localhost\\Debian\\home\\me\\api'
  await poll(debianMember)
  await expect(
    pushCompanionMember({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the member lookup reads only host-qualified meta.
      store: storeWith(debianMember) as never,
      worktreeId: 'folder::fix',
      memberRootPath: debianMember
    })
  ).resolves.toMatchObject({ branch: 'main' })
  await poll(debianMember)
  expect(fake.spawned.filter((cwd) => cwd === debianMember)).toEqual([debianMember])
})

it("refuses a phone's diff re-read in a stopped distro; its open or Retry may start the distro", async () => {
  // Its own distro: earlier tests woke theirs, and a just-woken distro's stop is not held.
  const alpineMember = '\\\\wsl.localhost\\Alpine\\home\\me\\api'
  const method = GIT_TASK_FOLDER_METHODS.find((entry) => entry.name === 'git.taskFolderMemberDiff')!
  const runtime = {
    showManagedWorktree: async () => ({ id: 'folder::fix', hostId: 'local' }),
    requireStore: () => storeWith(alpineMember)
  }
  const diff = (raw: Record<string, unknown>) =>
    method.handler(
      method.params.parse({
        worktree: 'id:folder::fix',
        memberRootPath: alpineMember,
        filePath: 'a.txt',
        ...raw
      }),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the diff handler reads only these two runtime members.
      { runtime } as unknown as Parameters<typeof method.handler>[1]
    )
  await expect(diff({})).rejects.toThrow(/is not running/)
  expect(shareTouches()).toEqual([])
  expect(fake.spawned).toEqual([])
  await expect(diff({ wakeWslDistro: true })).resolves.toHaveProperty('diff')
  expect(fake.running).toBe(true)
})

it("reads a member whose distro started outside Orca on the user's Refresh, and ends the stopped hold", async () => {
  // Its own distro: earlier tests woke theirs, and a just-woken distro's stop is not held.
  const kaliMember = '\\\\wsl.localhost\\Kali\\home\\me\\api'
  const method = GIT_TASK_FOLDER_METHODS.find((entry) => entry.name === 'git.taskFolderStatus')!
  const runtime = {
    showManagedWorktree: async () => ({ id: 'folder::fix', hostId: 'local' }),
    requireStore: () => storeWith(kaliMember)
  }
  const status = (raw: Record<string, unknown>) =>
    method.handler(
      method.params.parse({ worktree: 'id:folder::fix', ...raw }),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the status handler reads only these two runtime members.
      { runtime } as unknown as Parameters<typeof method.handler>[1]
    )
  const errors = (snapshot: Awaited<ReturnType<typeof status>>) =>
    snapshot.repositories.map((repo) => repo.error ?? null)

  expect(errors(await status({}))).toEqual([expect.stringMatching(/is not running/)])
  // Started outside Orca: a poll still trusts the held "stopped" answer.
  fake.running = true
  expect(errors(await status({}))).toEqual([expect.stringMatching(/is not running/)])

  expect(errors(await status({ wakeWslDistro: true }))).toEqual([null])
  expect(errors(await status({}))).toEqual([null])
})

it("never boots an offline bridge member's distro on Refresh, even through another allowed root in it", async () => {
  noteWslBridgeOffline(true)
  setWslBridgeOfflineProjectRoots(() => [member])
  try {
    const status = await collectAuthorizedMultiRepoStatus(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the status read uses only host-qualified meta and allowed roots, both stubbed.
      storeWith(member) as never,
      {
        worktreeId: 'folder::fix',
        workspaceRoot: 'C:\\tasks\\fix',
        discoverNested: false,
        wakeWslDistro: true
      }
    )
    expect(status.repositories[0]?.error).toMatch(/WSL_BRIDGE_OFFLINE 'Ubuntu'/)
    expect(shareTouches()).toEqual([])
    expect(fake.spawned).toEqual([])
  } finally {
    resetWslBridgeOfflineForTests()
  }
})
