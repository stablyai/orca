import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readWorktreeRecordsInUse } from './distro-worktree-kept-records'
import { writeDistroWorktreeMove, type DistroWorktreeMove } from './distro-worktree-move-journal'

const LOCK = 'Orca moved this worktree to a Windows folder; this one is kept.'
let root: string
let entry: string

const journal = (phase: DistroWorktreeMove['phase'], oldPath = '/home/dev/feat'): void =>
  writeDistroWorktreeMove(root, {
    version: 1,
    migrationId: 'm1',
    profileId: 'p1',
    projectId: 'p',
    distro: 'Ubuntu',
    worktrees: [
      {
        repoIds: ['r'],
        repoPath: root,
        entry,
        oldPath,
        targetPath: 'C:\\orca\\feat',
        targetInDistro: '/mnt/c/orca/feat',
        onlyInOldFolder: { names: [], total: 0 },
        branch: 'refs/heads/feat',
        commit: 'a'.repeat(40)
      }
    ],
    stayed: [],
    phase,
    worktreeIds: [],
    rewrittenStores: [],
    createdAt: '2026-12-01T00:00:00.000Z'
  })
const links = async () => (await readWorktreeRecordsInUse(root, root)).map(({ link }) => link)

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'kept-records-'))
  entry = join(root, 'worktrees', 'feat')
  await mkdir(entry, { recursive: true })
  await writeFile(join(entry, 'gitdir'), '/home/dev/feat/.git\n')
  await writeFile(join(entry, 'locked'), LOCK)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

it.each(['profile-rewritten', 'finished'] as const)(
  'leaves out the old folder of a move that is %s',
  async (phase) => {
    journal(phase)
    expect(await links()).toEqual([])
  }
)

it.each<[string, () => unknown]>([
  ['no move is journaled', () => {}],
  ['the move is not done', () => journal('checked-out')],
  ['the move was of another folder', () => journal('finished', '/home/dev/other')],
  [
    'someone made a new worktree there since',
    async () => {
      journal('finished')
      await rm(join(entry, 'locked'))
    }
  ],
  [
    'the journal can not be read',
    async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      await mkdir(join(root, 'distro-worktree-moves'))
      await writeFile(join(root, 'distro-worktree-moves', 'm1.json'), '{')
    }
  ]
])('counts it while %s', async (_name, arrange) => {
  await arrange()
  expect(await links()).toEqual(['/home/dev/feat/.git'])
})
