import { afterEach, expect, it, vi } from 'vitest'
import type { DistroWorktreeMovePlan } from '#shared/wsl-move/distro-worktree-move-types'
import type { WslDriveProjectBlocker } from '#shared/wsl-move/wsl-drive-project-types'
import { checkWslDriveProject } from './wsl-drive-project-check'
import { noteLeftByRepair } from './wsl-worktrees-in-distro'

const made = (...paths: string[]): WslDriveProjectBlocker => ({
  kind: 'wsl-authored-worktrees',
  repoId: 'r',
  paths
})
const checkWorktreeMoves = vi.fn()
const look = (
  blockers: WslDriveProjectBlocker[],
  plan?: DistroWorktreeMovePlan,
  runsWindowsGit = true
) => {
  checkWorktreeMoves.mockResolvedValue(plan)
  vi.stubGlobal('window', {
    api: { wslDriveProject: { preview: async () => ({ blockers }), checkWorktreeMoves } }
  })
  return checkWslDriveProject('p', false, { target: 'windows', runsWindowsGit })
}

afterEach(() => {
  vi.unstubAllGlobals()
  checkWorktreeMoves.mockReset()
})

it('leaves workspaces on a drive to Repair and does not look into the distro for them', async () => {
  const blockers = [made('/mnt/c/one')]
  expect(await look(blockers)).toMatchObject({ otherBlockers: blockers, worktreeMoves: null })
  expect(checkWorktreeMoves).not.toHaveBeenCalled()
})

it('keeps only the workspaces on a drive for Repair while the distro is stopped', async () => {
  const stopped = { outcome: 'distro-stopped', distro: 'Ubuntu' } as const
  expect(await look([made('/mnt/c/one', '/home/dev/two')], stopped)).toMatchObject({
    otherBlockers: [made('/mnt/c/one')],
    worktreeMoves: stopped
  })
})

// Repaired on its own, a workspace is lost to the WSL Git that Orca still runs there.
it('never offers Repair on WSL Git beside workspaces that have to move', async () => {
  const stopped = { outcome: 'distro-stopped', distro: 'Ubuntu' } as const
  expect(await look([made('/mnt/c/one', '/home/dev/two')], stopped, false)).toMatchObject({
    otherBlockers: [],
    worktreeMoves: stopped
  })
})

it('goes by what the running distro says, whatever the folder is called', async () => {
  const plan: DistroWorktreeMovePlan = {
    outcome: 'checked',
    distro: 'Ubuntu',
    worktrees: [{ path: '/home/dev/two', canMove: false, blocker: { kind: 'locked' } }],
    chats: [],
    nestedCheckouts: []
  }
  // This distro mounts drives at its root.
  expect(await look([made('/c/one', '/home/dev/two')], plan)).toMatchObject({
    otherBlockers: [made('/c/one')],
    worktreeMoves: plan
  })
  const onlyOnDrive = [made('/c/one')]
  expect(await look(onlyOnDrive, { ...plan, worktrees: [] })).toMatchObject({
    otherBlockers: onlyOnDrive,
    worktreeMoves: null
  })
})

// Offered again and again, Repair would hide the move for good.
it('asks the distro about one Repair left alone, whatever its folder is called', async () => {
  const stopped = { outcome: 'distro-stopped', distro: 'Ubuntu' } as const
  noteLeftByRepair('p', ['/mnt/c/own'])
  expect(await look([made('/mnt/c/own')], stopped)).toMatchObject({
    otherBlockers: [],
    worktreeMoves: stopped
  })
})
