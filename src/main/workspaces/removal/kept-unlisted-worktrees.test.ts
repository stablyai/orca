// Deciding wrongly here deletes the tabs, terminal output and workspace links of a worktree that still exists.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { UnknownWorkspaceTerminals } from '../../runtime/workspaces/removal/unknown-workspace-terminals'
import { WorkspaceRemovalPart } from '../../runtime/workspaces/removal/workspace-removal-part'
import { pruneMetadataMissingFromAuthoritativeLocalScan } from '../catalog/authoritative-local-worktree-metadata-pruning'
import { getLocalWorktreeScanGeneration } from '../catalog/local-worktree-scan-generation'
import { pruneLineageForMissingRepoWorktrees } from '../catalog/worktree-lineage-pruning'
import { keptUnlistedLineageIds, keptUnlistedWorktreeIds } from './kept-unlisted-worktrees'
import {
  forgetWorkspacesRemovedInOrca,
  noteWorkspaceRemovedInOrca
} from './workspaces-removed-in-orca'

const drive = vi.hoisted((): { present: Set<string>; probed: string[] } => ({
  present: new Set(),
  probed: []
}))
vi.mock('../catalog/local-worktree-path-presence', () => ({
  localWorktreePathPresence: async (path: string) => {
    const probed = path.replaceAll('\\', '/')
    drive.probed.push(probed)
    return drive.present.has(probed) ? 'directory' : 'missing'
  }
}))

const DRIVE = 'C:/qamix/uc-c'
const DISTRO = '\\\\wsl.localhost\\qarun\\home\\u\\qamix\\uc-in'
const id = (path: string) => `${repo.id}::${path}`
const main = (): GitWorktreeInfo => ({
  path: repo.path,
  head: 'a',
  branch: 'refs/heads/main',
  isBare: false,
  isMainWorktree: true
})
const sessionWith = (...paths: string[]) => ({
  getAllWorkspaceSessionPartitionIds: () => ['local' as const],
  getWorkspaceSession: () =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the tab keys are read.
    ({ tabsByWorktree: Object.fromEntries(paths.map((path) => [id(path), []])) }) as never
})

let root: string
let repo: Repo
let runs = 0

/** Points one of the repo's records at `path`, as the Git that wrote it would. */
function record(name: string, path: string): void {
  writeFileSync(join(repo.path, '.git', 'worktrees', name, 'gitdir'), `${path}/.git\n`)
}

const kept = (...paths: string[]) => keptUnlistedWorktreeIds(sessionWith(...paths), repo, [main()])

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-kept-worktree-')))
  runs += 1
  repo = { id: `r${runs}`, path: join(root, 'repo'), displayName: 'r', badgeColor: '', addedAt: 0 }
  mkdirSync(repo.path)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo.path, stdio: 'pipe' })
  git('init', '-q')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init')
  git('worktree', 'add', '-q', join(root, 'on-drive'))
  git('worktree', 'add', '-q', join(root, 'in-distro'))
  record('on-drive', '/mnt/c/qamix/uc-c')
  record('in-distro', '/home/u/qamix/uc-in')
  drive.present = new Set(['C:/qamix', DRIVE, `${DRIVE}/.git`])
  drive.probed = []
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

it('keeps worktrees the current Git cannot read, without looking at the distro', async () => {
  await expect(kept(DRIVE, DISTRO)).resolves.toEqual([id(DRIVE), id(DISTRO)])
  expect(drive.probed.filter((path) => !path.startsWith('C:/'))).toEqual([])
})

it('keeps a repaired worktree that WSL Git cannot read yet', async () => {
  record('on-drive', DRIVE)
  await expect(kept(DRIVE)).resolves.toEqual([id(DRIVE)])
})

it('keeps worktrees named by a relative link, wherever the distro mounts the drive', async () => {
  const depth = join(repo.path, '.git', 'worktrees', 'in-distro').split('/').length - 1
  drive.present.clear()
  for (const mountDepth of [1, 2, 4]) {
    const top = '../'.repeat(depth + mountDepth)
    record('in-distro', `${top}home/u/qamix/uc-in`)
    record('on-drive', `${top}win/e/qamix/away`)
    await expect(kept(DISTRO, 'E:/qamix/away')).resolves.toEqual([id(DISTRO), id('E:/qamix/away')])
  }
  record('on-drive', '/drives/e/qamix/away')
  await expect(kept(DISTRO, 'E:/qamix/away', 'E:/qamix/other')).resolves.toEqual([
    id(DISTRO),
    id('E:/qamix/away')
  ])
})

it('counts the steps of a relative link from the real folder of a repo opened through a junction', async () => {
  const depth = join(repo.path, '.git', 'worktrees', 'in-distro').split('/').length - 1
  record('in-distro', `${'../'.repeat(depth + 1)}home/u/qamix/uc-in`)
  const deeper = join(root, 'a', 'b', 'c')
  mkdirSync(deeper, { recursive: true })
  symlinkSync(repo.path, join(deeper, 'link'), 'junction')
  repo.path = join(deeper, 'link')
  await expect(kept(DISTRO)).resolves.toEqual([id(DISTRO)])
})

it('keeps what a damaged record may have named', async () => {
  const file = join(repo.path, '.git', 'worktrees', 'in-distro', 'gitdir')
  for (const text of ['', '\0'.repeat(16), '/home/u', '/home/u/qamix/uc-in/.git\0\0']) {
    writeFileSync(file, text)
    await expect(kept(DISTRO)).resolves.toEqual([id(DISTRO)])
  }
  rmSync(file)
  await expect(kept(DISTRO)).resolves.toEqual([id(DISTRO)])
})

it('keeps the saved session while the drive is away, whichever way Git spells it', async () => {
  const away = 'E:/qamix/away'
  record('on-drive', '/mnt/e/qamix/away')
  const pruneSessions = vi.fn((_scan: unknown, ids: readonly string[]) => [...ids])
  const prune = () =>
    pruneMetadataMissingFromAuthoritativeLocalScan({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pruning reads only these.
      store: {
        getRepos: () => [repo],
        getProfileStorageDirectory: () => root,
        pruneSessionlessMissingLocalWorktreeMetadataForRepo: () => [],
        parts: {
          sessions: {
            selectRemovableLocalWorktreeSessionOwnersForRepo: () => [id(away)],
            pruneMissingLocalWorktreeSessionsForRepo: pruneSessions
          }
        }
      } as never,
      repo,
      gitWorktrees: [main(), { ...main(), path: '/mnt/e/qamix/away', prunable: true }],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no metadata rows take part.
      scan: { repo, metadata: [] } as never,
      scanGeneration: getLocalWorktreeScanGeneration(repo.id),
      pathsExistOrAreUnverifiable: async (paths) => new Map(paths.map((path) => [path, false]))
    })
  await prune()
  expect(pruneSessions).not.toHaveBeenCalled()
  rmSync(join(repo.path, '.git', 'worktrees', 'on-drive'), { recursive: true })
  await prune()
  expect(pruneSessions).toHaveBeenCalledWith(expect.anything(), [id(away)])
})

it('keeps a worktree made again where one was removed, also without a window', async () => {
  noteWorkspaceRemovedInOrca(id(DRIVE))
  await keptUnlistedWorktreeIds(sessionWith(DRIVE), repo, [main(), { ...main(), path: DRIVE }])
  await expect(kept(DRIVE)).resolves.toEqual([id(DRIVE)])
})

it('keeps a worktree whose whole drive is away', async () => {
  drive.present.clear()
  await expect(kept(DRIVE)).resolves.toEqual([id(DRIVE)])
})

it('keeps everything it cannot check', async () => {
  rmSync(join(repo.path, '.git'), { recursive: true })
  await expect(kept(DISTRO)).resolves.toEqual([id(DISTRO)])
})

it('lets go of a worktree removed with Git, by hand or in Orca', async () => {
  for (const name of ['on-drive', 'in-distro']) {
    rmSync(join(repo.path, '.git', 'worktrees', name), { recursive: true })
  }
  drive.present = new Set(['C:/qamix'])
  await expect(kept(DRIVE, DISTRO)).resolves.toEqual([])

  mkdirSync(join(repo.path, '.git', 'worktrees', 'on-drive'), { recursive: true })
  record('on-drive', '/mnt/c/qamix/uc-c')
  await expect(kept(DRIVE)).resolves.toEqual([])

  drive.present.add(DRIVE).add(`${DRIVE}/.git`)
  noteWorkspaceRemovedInOrca(id(DRIVE))
  await expect(kept(DRIVE)).resolves.toEqual([])
  forgetWorkspacesRemovedInOrca('local', [id(DRIVE)])
})

it('does not take one worktree for another', async () => {
  rmSync(join(repo.path, '.git', 'worktrees', 'in-distro'), { recursive: true })
  await expect(
    kept(
      '\\\\wsl.localhost\\qarun\\home\\u\\qamix\\uc-c',
      '\\\\wsl.localhost\\qarun\\home\\u\\QAMIX\\uc-in',
      'C:/qamix/uc-c-2'
    )
  ).resolves.toEqual([])
})

it('keeps a published worktree whose tabs are not saved yet', async () => {
  await keptUnlistedWorktreeIds(sessionWith(), repo, [main(), { ...main(), path: DRIVE }])
  await expect(kept()).resolves.toEqual([id(DRIVE)])
})

it('keeps worktrees of an unmounted macOS or Linux drive until they are deleted', async () => {
  const mount = join(root, 'mount')
  const paths = [join(mount, 'plain'), join(mount, 'relative')]
  record('on-drive', paths[0])
  record('in-distro', '../../../../mount/relative')
  for (const platform of ['darwin', 'linux'] as const) {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    drive.present.clear()
    await expect(kept(...paths, join(mount, 'never-registered'))).resolves.toEqual(paths.map(id))
    drive.present.add(mount)
    await expect(kept(...paths)).resolves.toEqual([])
  }
  drive.present.clear()
  rmSync(join(repo.path, '.git', 'worktrees', 'in-distro'), { recursive: true })
  await expect(kept(...paths)).resolves.toEqual([id(paths[0])])
})

it('changes nothing on other hosts and in folder projects', async () => {
  repo.executionHostId = 'ssh:box'
  await expect(kept(DRIVE, DISTRO)).resolves.toEqual([])
  repo.executionHostId = 'local'
  repo.kind = 'folder'
  await expect(kept(DRIVE, DISTRO)).resolves.toEqual([])
})

it('stops, and so deletes the output of, only terminals of removed worktrees', async () => {
  const gone = 'C:/qamix/gone'
  const part = new WorkspaceRemovalPart(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what the missing-worktree stop reads.
    {
      host: {
        service: { parts: { stops: { stopTerminalsForWorktree: async () => ({ stopped: 1 }) } } },
        getLocalProvider: () => null,
        inputs: {}
      },
      catalog: {
        resolveRepoSelectorForConnection: async () => repo,
        invalidateWorktreeCatalog: () => {},
        listDetectedWorktreesForResolvedRepo: async () => ({ authoritative: true, worktrees: [] })
      }
    } as never
  )
  await expect(
    part.teardownMissingManagedWorktreeTerminals(repo.id, [id(DRIVE), id(DISTRO), id(gone)])
  ).resolves.toEqual({ stoppedWorktreeIds: [id(gone)] })
})

it('ends live terminals of a removed workspace, never on a failed listing or after a rename', async () => {
  const gone = id('C:/qamix/gone')
  let authoritative = false
  let priorWorktreeIds: string[] = []
  const stopped: string[] = []
  const pty = { ptyId: `${gone}@@1`, worktreeId: gone, connected: true }
  const again = `${gone}@@made-again`
  const part = new WorkspaceRemovalPart(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what this stop reads.
    {
      host: {
        store: { getRepos: () => [repo] },
        requireStore: () => ({
          getAllWorktreeMeta: () => ({ [id('C:/new')]: { priorWorktreeIds } })
        }),
        service: {
          parts: {
            stops: {
              stopTerminalsForWorktree: async (
                _id: string,
                { stopPty }: { stopPty: (id: string, stop: () => Promise<boolean>) => unknown }
              ) => {
                for (const ptyId of [pty.ptyId, again]) {
                  await stopPty(ptyId, async () => stopped.push(ptyId) > 0)
                }
              }
            }
          }
        },
        getLocalProvider: () => null,
        inputs: {}
      },
      records: {
        ptysById: new Map([[pty.ptyId, pty]]),
        intentionalPtyStops: { mark: () => () => {} }
      },
      catalog: {
        invalidateWorktreeCatalog: () => {},
        listDetectedWorktreesForResolvedRepo: async () => ({ authoritative, worktrees: [] })
      }
    } as never
  )
  await part.endTerminalsOfRemovedWorkspaces([pty])
  expect(stopped).toEqual([])
  authoritative = true
  priorWorktreeIds = [gone]
  await part.endTerminalsOfRemovedWorkspaces([pty])
  expect(stopped).toEqual([])
  priorWorktreeIds = []
  await part.endTerminalsOfRemovedWorkspaces([pty])
  expect(stopped).toEqual([pty.ptyId])
})

it('ends the terminals of a project only on the record of its removal, never once it is registered again', async () => {
  const worktreeId = id('C:/qamix/gone')
  let registered: Repo[] = []
  let recorded: string[] = []
  const stopped: string[] = []
  const terminals = new UnknownWorkspaceTerminals({
    getRepos: () => registered,
    getAllWorktreeMeta: () => ({}),
    findLive: (terminal) => ({ ...terminal, rootPid: undefined }),
    provenRemoved: async () => null,
    stop: async ({ id: projectId }, ended) => {
      stopped.push(projectId)
      return new Set(ended.map(({ ptyId }) => ptyId))
    },
    removedProjects: {
      list: () => recorded,
      forget: (projectId) => (recorded = recorded.filter((known) => known !== projectId))
    },
    listRunningProjectIds: async () => new Set()
  })
  const end = () => terminals.end([{ ptyId: `${worktreeId}@@1`, worktreeId }])
  await end()
  recorded = [repo.id]
  registered = [repo]
  await end()
  expect([stopped, recorded]).toEqual([[], []])
  recorded = [repo.id]
  registered = []
  await end()
  expect([stopped, recorded]).toEqual([[repo.id], []])
})

it('keeps the parent/child link of an unreadable worktree', async () => {
  const removed: string[] = []
  const lineage = { [id(DISTRO)]: { parentWorktreeId: id(DRIVE), parentWorktreeInstanceId: 'p' } }
  const store = {
    getRepos: () => [repo],
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: vi.fn(),
    getAllWorktreeLineage: () => lineage,
    removeWorktreeLineage: (target: { id: string }) => removed.push(target.id)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pruning reads only these.
  const lineageStore = store as never
  const prune = async () =>
    pruneLineageForMissingRepoWorktrees(lineageStore, repo, [main()], {
      preservedMetadataCandidateIds: new Set(
        await keptUnlistedLineageIds(lineageStore, repo, [main()])
      )
    })
  await prune()
  expect(removed).toEqual([])
  rmSync(join(repo.path, '.git', 'worktrees', 'in-distro'), { recursive: true })
  await prune()
  expect(removed).toEqual([id(DISTRO)])
})
