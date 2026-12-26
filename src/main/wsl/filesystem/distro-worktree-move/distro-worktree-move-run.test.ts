// Real Git and journal: two worktrees move together or not at all, wherever a crash stops them.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DistroWorktreeMoveCheck } from '../../../../shared/wsl-move/distro-worktree-move-types'
import {
  isDistroWorktreeMoveSettled,
  listDistroWorktreeMoves,
  mayHaveDistroWorktreeMoves,
  writeDistroWorktreeMove,
  type DistroWorktreeMove,
  type MovingDistroWorktree
} from './distro-worktree-move-journal'
import { listDistroWorktreeMoveNotices } from './distro-worktree-move-notices'
import { runDistroWorktreeMove, settleDistroWorktreeMoves } from './distro-worktree-move-run'

const run = promisify(execFile)
const NAMES = ['one', 'two']

let root: string
let worktrees: MovingDistroWorktree[]

const git = async (args: string[], cwd: string): Promise<string> =>
  (
    await run('git', args, {
      cwd,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
        GIT_CONFIG_NOSYSTEM: '1'
      }
    })
  ).stdout
const headRef = async (folder: string): Promise<string> =>
  (await git(['rev-parse', '--symbolic-full-name', 'HEAD'], folder)).trim()
const phases = () => listDistroWorktreeMoves(root).map(({ phase }) => phase)
const checkOf = (worktree: MovingDistroWorktree): DistroWorktreeMoveCheck => ({
  path: worktree.oldPath,
  canMove: true,
  branch: worktree.branch,
  commit: worktree.commit,
  targetPath: worktree.targetPath,
  onlyInOldFolder: worktree.onlyInOldFolder
})
const start = (runGit = git, check = async (worktree: MovingDistroWorktree) => checkOf(worktree)) =>
  runDistroWorktreeMove(
    { userDataPath: root, git: runGit, check, now: () => new Date(0) },
    { profileId: 'p1', projectId: 'p', distro: 'Ubuntu', worktrees, stayed: [] }
  )
const nextStart = (profileId = 'p1') =>
  settleDistroWorktreeMoves({ userDataPath: root, git }, profileId)
const expectAllOld = async (): Promise<void> => {
  for (const { oldPath, branch, targetPath } of worktrees) {
    expect(await headRef(oldPath)).toBe(branch)
    expect(existsSync(targetPath)).toBe(false)
  }
}
const expectAllMoved = async (): Promise<void> => {
  for (const { oldPath, branch, targetPath } of worktrees) {
    expect(await headRef(targetPath)).toBe(branch)
    expect(await headRef(oldPath)).toBe('HEAD')
  }
}

const setUp = async (): Promise<void> => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'distro-move-run-')))
  const repoPath = join(root, 'app')
  await writeFile(join(root, 'gitconfig'), '[user]\n\tname = t\n\temail = t@example.com\n')
  await git(['init', '-q', '-b', 'main', repoPath], root)
  await writeFile(join(repoPath, 'a.txt'), 'a')
  await git(['add', '-A'], repoPath)
  await git(['commit', '-qm', 'first'], repoPath)
  const commit = (await git(['rev-parse', 'HEAD'], repoPath)).trim()
  worktrees = NAMES.map((name) => ({
    repoIds: ['r'],
    repoPath,
    entry: join(repoPath, '.git', 'worktrees', name),
    oldPath: join(root, 'home', name),
    targetPath: join(root, 'windows', name),
    targetInDistro: `/mnt/c/${name}`,
    onlyInOldFolder: { names: [], total: 0 },
    branch: `refs/heads/${name}`,
    commit
  }))
  for (const name of NAMES) {
    await git(['worktree', 'add', '-q', '-b', name, join(root, 'home', name)], repoPath)
  }
}
const EARLIER: Omit<DistroWorktreeMove, 'worktrees'> = {
  version: 1,
  migrationId: 'earlier',
  profileId: 'p1',
  projectId: 'p',
  distro: 'Ubuntu',
  stayed: [],
  phase: 'left',
  worktreeIds: [],
  rewrittenStores: [],
  createdAt: '2026-12-01T00:00:00.000Z'
}
const cleanUp = () => rm(root, { recursive: true, force: true })

describe.skipIf(process.platform === 'win32')('moving worktrees together', () => {
  beforeEach(setUp)
  afterEach(async () => {
    vi.restoreAllMocks()
    await cleanUp()
  })

  it('has every commit in the journal before Git runs, and moves all', async () => {
    let first: unknown
    const outcomes = await start(async (args, cwd) => {
      first ??= listDistroWorktreeMoves(root)
      return git(args, cwd)
    })
    expect(first).toMatchObject([
      { phase: 'prepared', worktrees: worktrees.map(({ branch, commit }) => ({ branch, commit })) }
    ])
    expect(outcomes.map(({ outcome }) => outcome)).toEqual(['checked-out', 'checked-out'])
    expect(phases()).toEqual(['checked-out'])
    await expectAllMoved()
  })

  // Sets up a real repository again for every crash point, which can exceed the default timeout.
  it('has all or none moved after a crash at any step, also between the two', async () => {
    let steps = 0
    await start(async (args, cwd) => {
      steps += 1
      return git(args, cwd)
    })
    const ends = new Set<string>()
    for (let last = 1; last <= steps; last += 1) {
      await cleanUp()
      await setUp()
      let step = 0
      // Every later step fails too: the process is gone.
      const crashing: typeof git = async (args, cwd) => {
        step += 1
        if (step > last) {
          throw new Error('crash')
        }
        return git(args, cwd)
      }
      await start(crashing).catch(() => {})
      await nextStart()
      const end = phases().join() || 'put-back'
      ends.add(end)
      await (end === 'checked-out' ? expectAllMoved() : expectAllOld())
    }
    expect([...ends].toSorted()).toEqual(['checked-out', 'put-back'])
  }, 60_000)

  it('goes on when it stopped after the last worktree', async () => {
    let step = 0
    let steps = 0
    await start(async (args, cwd) => {
      steps += 1
      return git(args, cwd)
    })
    await cleanUp()
    await setUp()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(
      start(async (args, cwd) => {
        step += 1
        // The very last look at the second new folder.
        if (step >= steps) {
          throw new Error('crash')
        }
        return git(args, cwd)
      })
    ).rejects.toThrow('crash')
    expect(phases()).toEqual(['prepared'])
    await nextStart('another profile')
    expect(phases()).toEqual(['prepared'])
    await nextStart()
    expect(phases()).toEqual(['checked-out'])
    await expectAllMoved()
  })

  it('puts the first back when the second changed since the confirmation', async () => {
    const changed: DistroWorktreeMoveCheck = {
      path: worktrees[1]!.oldPath,
      canMove: false,
      blocker: { kind: 'uncommitted-changes' }
    }
    const outcomes = await start(git, async (worktree) =>
      worktree === worktrees[1] ? changed : checkOf(worktree)
    )
    expect(outcomes).toEqual([
      { path: worktrees[0]!.oldPath, outcome: 'put-back', detail: null },
      { path: worktrees[1]!.oldPath, outcome: 'changed', check: changed }
    ])
    expect(phases()).toEqual([])
    await expectAllOld()
  })

  it('puts the first back when Git refuses the second, and says why', async () => {
    const outcomes = await start(async (args, cwd) => {
      if (args[0] === 'worktree' && args[1] === 'add' && args.includes('two')) {
        throw new Error('disk full')
      }
      return git(args, cwd)
    })
    expect(outcomes).toMatchObject([
      { outcome: 'put-back', detail: null },
      { outcome: 'put-back', detail: 'disk full' }
    ])
    expect(phases()).toEqual([])
    await expectAllOld()
  })
  it('neither takes over nor deletes a checkout someone made where the second would go', async () => {
    const { repoPath, targetPath, commit } = worktrees[1]!
    await git(['worktree', 'add', '-q', '--detach', targetPath, commit], repoPath)
    const outcomes = await start()
    expect(outcomes.map(({ outcome }) => outcome)).toEqual(['put-back', 'put-back'])
    expect(existsSync(worktrees[0]!.targetPath)).toBe(false)
    expect(existsSync(join(targetPath, 'a.txt'))).toBe(true)
    expect(await headRef(worktrees[1]!.oldPath)).toBe('refs/heads/two')
  })

  it('tells of a branch it could not give back, until the next try moves it', async () => {
    const [one, two] = [worktrees[0]!, worktrees[1]!]
    const outcomes = await start(async (args, cwd) => {
      if (args[0] === 'worktree' && args[1] === 'add' && args.includes('two')) {
        // Someone works on in the first new folder meanwhile, and switches the second old one.
        await git(['commit', '-q', '--allow-empty', '-m', 'theirs'], one.targetPath)
        await git(['switch', '-q', '-c', 'other'], two.oldPath)
        throw new Error('disk full')
      }
      return git(args, cwd)
    })
    const { oldPath, targetPath, branch } = one
    expect(outcomes).toEqual([
      { path: oldPath, outcome: 'left', detail: null, branch, targetPath, hasNewFolder: true },
      { path: two.oldPath, outcome: 'put-back', detail: 'disk full' }
    ])
    const owner = { profileId: 'p1', projectId: 'p' }
    expect(listDistroWorktreeMoveNotices(root, owner)).toMatchObject([
      {
        kind: 'not-given-back',
        worktrees: [{ path: oldPath, targetPath, branch, hasNewFolder: true }]
      }
    ])
    // It holds the project no longer, and a start has nothing to do for it.
    expect(listDistroWorktreeMoves(root).every(isDistroWorktreeMoveSettled)).toBe(true)
    expect(mayHaveDistroWorktreeMoves(root, 'p1')).toBe(false)

    await cleanUp()
    await setUp()
    writeDistroWorktreeMove(root, { ...EARLIER, worktrees: [worktrees[0]!] })
    await start()
    expect(phases()).toEqual(['checked-out'])
  })
})
