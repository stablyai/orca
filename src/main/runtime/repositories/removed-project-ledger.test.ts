import { mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  beginProjectRemoval,
  isRemovedCopyOfProject,
  isRemovedProjectAtRepoLocation,
  readProjectIdentity,
  settledRemovedProjects
} from './removed-project-ledger'

const NEW = '7319a84d-f391-4530-b66d-b3ca61acfbb6'

let sandbox = ''
/** A git checkout of its own per test: the ledger is per process. */
async function checkout(name: string): Promise<string> {
  const path = join(sandbox, name)
  await mkdir(join(path, '.git'), { recursive: true })
  return path
}
function project(id: string, path: string, over: Partial<Repo> = {}): Repo {
  return { id, path, kind: 'git', displayName: 'app', badgeColor: '', addedAt: 0, ...over }
}
/** Runs every queued promise continuation, so anything not blocked has settled. */
const drainMicrotasks = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('removed-project ledger', () => {
  beforeAll(async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-removed-ledger-')))
  })
  afterAll(async () => {
    await rm(sandbox, { recursive: true, force: true, maxRetries: 3 })
  })

  it('hands a removed project to a re-add only after its teardown has finished', async () => {
    const path = await checkout('a')
    const finishTeardown = beginProjectRemoval(project('old-a', path))
    const order: string[] = []
    const settled = settledRemovedProjects(project(NEW, path)).then((tombstones) => {
      order.push('settled')
      return tombstones
    })
    await drainMicrotasks()
    order.push('teardown finished')
    finishTeardown()
    expect((await settled).map((tombstone) => tombstone.repoId)).toEqual(['old-a'])
    expect(order).toEqual(['teardown finished', 'settled'])
  })

  it('does not wait for a removal at another location', async () => {
    beginProjectRemoval(project('old-b1', await checkout('b1')))
    const path = await checkout('b2')
    beginProjectRemoval(project('old-b2', path))()
    expect(
      (await settledRemovedProjects(project(NEW, path))).map((tombstone) => tombstone.repoId)
    ).toEqual(['old-b2'])
  })

  it('records no tombstone when the identity could not be read', async () => {
    const missing = join(sandbox, 'deleted-before-removal')
    beginProjectRemoval(project('old-c', missing))()
    expect(await settledRemovedProjects(project(NEW, missing))).toEqual([])
  })

  it('records nothing for an SSH project: its path is on the remote machine', async () => {
    const remote: Partial<Repo> = { connectionId: 'box', executionHostId: 'ssh:box' }
    const path = await checkout('d')
    beginProjectRemoval(project('old-d', path, remote))
    expect(await settledRemovedProjects(project(NEW, path, remote))).toEqual([])
  })

  it('hands over a renamed project by its identity, after its teardown has finished (#79529)', async () => {
    const oldPath = await checkout('e')
    const newPath = join(sandbox, 'e-renamed')
    beginProjectRemoval(project('old-e', oldPath))()
    // Recorded before the rename; the second removal's teardown is the one still running.
    await settledRemovedProjects(project(NEW, oldPath))
    const finishTeardown = beginProjectRemoval(project('old-e', oldPath))
    await rename(oldPath, newPath)
    const identity = await readProjectIdentity(project(NEW, newPath))
    const order: string[] = []
    const settled = settledRemovedProjects(project(NEW, newPath), identity).then((tombstones) => {
      order.push('settled')
      return tombstones
    })
    await drainMicrotasks()
    order.push('teardown finished')
    finishTeardown()
    expect((await settled).map((tombstone) => tombstone.repoId)).toEqual(['old-e'])
    expect(order).toEqual(['teardown finished', 'settled'])
    expect(await settledRemovedProjects(project(NEW, newPath), null)).toEqual([])
  })
})

describe('isRemovedCopyOfProject', () => {
  const removed = {
    repoId: 'old',
    path: '/work/old-name',
    kind: 'git' as const,
    executionHostId: 'local',
    identity: '1:10:1700'
  }
  const renamed = project(NEW, '/work/new-name')

  it('claims a renamed project only for the same host, kind and identity', () => {
    expect(isRemovedCopyOfProject(removed, renamed, '1:10:1700')).toBe(true)
    expect(isRemovedCopyOfProject(removed, renamed, '1:10:1800')).toBe(false)
    expect(isRemovedCopyOfProject(removed, renamed, null)).toBe(false)
    expect(isRemovedCopyOfProject(removed, { ...renamed, kind: 'folder' }, '1:10:1700')).toBe(false)
    expect(
      isRemovedCopyOfProject(removed, { ...renamed, executionHostId: 'ssh:box' }, '1:10:1700')
    ).toBe(false)
  })

  it('needs the same path where the filesystem reports no birth time: the inode may be reused', () => {
    const inodeOnly = { ...removed, identity: '1:10' }
    expect(isRemovedCopyOfProject(inodeOnly, renamed, '1:10')).toBe(false)
    expect(isRemovedCopyOfProject(inodeOnly, project(NEW, '/work/old-name'), '1:10')).toBe(true)
  })
})

describe('isRemovedProjectAtRepoLocation', () => {
  it('matches only the same host, kind and path (any path spelling)', () => {
    const folder = { id: NEW, path: String.raw`d:\projects\demo`, kind: 'folder' as const }
    const removed = {
      repoId: 'old',
      path: 'D:/projects/demo',
      kind: 'folder' as const,
      executionHostId: 'local'
    }
    expect(isRemovedProjectAtRepoLocation(removed, folder)).toBe(true)
    expect(isRemovedProjectAtRepoLocation(removed, { ...folder, kind: 'git' })).toBe(false)
    expect(isRemovedProjectAtRepoLocation(removed, { ...folder, path: 'D:/projects/other' })).toBe(
      false
    )
    expect(isRemovedProjectAtRepoLocation(removed, { ...folder, executionHostId: 'ssh:box' })).toBe(
      false
    )
  })
})
