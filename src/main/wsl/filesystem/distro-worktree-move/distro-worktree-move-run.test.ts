// When the journal is written and dropped; the Git steps themselves have their own real-Git test.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DistroWorktreeMoveCheck } from '../../../../shared/wsl-move/distro-worktree-move-types'
import * as branchMove from './distro-worktree-move-git'
import { listDistroWorktreeMoves } from './distro-worktree-move-journal'
import {
  runDistroWorktreeMove,
  settleDistroWorktreeMoves,
  type ConfirmedDistroWorktree
} from './distro-worktree-move-run'

vi.mock('./distro-worktree-move-git')
const moveBranch = vi.mocked(branchMove.moveBranchToTarget)
const recover = vi.mocked(branchMove.recoverBranchMove)

const confirmed: ConfirmedDistroWorktree = {
  profileId: 'profile-1',
  distro: 'Ubuntu',
  repoId: 'r',
  repoPath: 'C:\\app',
  entry: 'C:\\app\\.git\\worktrees\\feat',
  oldPath: '/home/dev/feat',
  targetPath: 'C:\\orca\\app\\feat',
  targetInDistro: '/mnt/c/orca/app/feat',
  stayed: [],
  onlyInOldFolder: { names: [], total: 0 },
  branch: 'refs/heads/feat',
  commit: 'a'.repeat(40)
}
const movable: DistroWorktreeMoveCheck = {
  path: confirmed.oldPath,
  canMove: true,
  branch: confirmed.branch,
  commit: confirmed.commit,
  targetPath: confirmed.targetPath,
  onlyInOldFolder: { names: [], total: 0 }
}

let userDataPath: string
const phases = (): string[] => listDistroWorktreeMoves(userDataPath).map(({ phase }) => phase)
const start = (check: DistroWorktreeMoveCheck = movable) =>
  runDistroWorktreeMove(
    { userDataPath, git: vi.fn(), check: async () => check, now: () => new Date(0) },
    confirmed
  )
const nextStart = (profileId = 'profile-1') =>
  settleDistroWorktreeMoves({ userDataPath, git: vi.fn() }, profileId)

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'distro-move-journal-'))
})
afterEach(() => {
  vi.resetAllMocks()
  rmSync(userDataPath, { recursive: true, force: true })
})

it('has the commit in the journal before Git changes anything', async () => {
  moveBranch.mockImplementation(async () => {
    expect(listDistroWorktreeMoves(userDataPath)).toMatchObject([
      { phase: 'prepared', commit: confirmed.commit, branch: confirmed.branch }
    ])
  })
  expect(await start()).toMatchObject({ outcome: 'checked-out' })
  expect(phases()).toEqual(['checked-out'])
})

it.each<[string, DistroWorktreeMoveCheck]>([
  [
    'it has uncommitted changes now',
    { path: '', canMove: false, blocker: { kind: 'uncommitted-changes' } }
  ],
  ['it has a new commit', { ...movable, commit: 'b'.repeat(40) }],
  ['it is on another branch', { ...movable, branch: 'refs/heads/other' }],
  ['the confirmed folder is taken', { ...movable, targetPath: 'C:\\orca\\app\\feat-2' }]
])('changes nothing when %s', async (_name, check) => {
  expect(await start(check)).toEqual({ outcome: 'changed', check })
  expect(moveBranch).not.toHaveBeenCalled()
  expect(phases()).toEqual([])
})

it('goes back when Git refuses a step, and forgets the move', async () => {
  moveBranch.mockRejectedValue(new Error('disk full'))
  recover.mockResolvedValue('put-back')
  expect(await start()).toEqual({ outcome: 'put-back', detail: 'disk full' })
  expect(phases()).toEqual([])
})

it('settles a stopped move at a later start of its own profile', async () => {
  moveBranch.mockRejectedValue(new Error('crash'))
  recover.mockRejectedValue(new Error('drive missing'))
  await expect(start()).rejects.toThrow('drive missing')
  expect(await nextStart()).toEqual([])
  expect(phases()).toEqual(['prepared'])

  recover.mockResolvedValue('finished')
  expect(await nextStart('profile-2')).toEqual([])
  expect(await nextStart()).toMatchObject([{ outcome: 'checked-out' }])
  expect(phases()).toEqual(['checked-out'])
  // From here only forward.
  recover.mockClear()
  expect(await nextStart()).toEqual([])
  expect(recover).not.toHaveBeenCalled()
})
