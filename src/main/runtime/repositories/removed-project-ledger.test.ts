import { mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  beginProjectRemoval,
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

  it('matches a renamed folder by filesystem identity (#79529)', async () => {
    const oldPath = await checkout('e')
    const finish = beginProjectRemoval(project('old-e', oldPath))
    const newPath = join(sandbox, 'e-renamed')
    await rename(oldPath, newPath)
    finish()
    const identity = await readProjectIdentity(project(NEW, newPath))
    const tombstones = await settledRemovedProjects(project(NEW, newPath), identity)
    expect(tombstones.map((tombstone) => tombstone.repoId)).toEqual(['old-e'])
    // Without an identity, or when the on-disk folder is a different one, a renamed path matches nothing.
    expect(await settledRemovedProjects(project(NEW, newPath), null)).toEqual([])
    expect(await settledRemovedProjects(project(NEW, newPath), `${identity}z`)).toEqual([])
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
