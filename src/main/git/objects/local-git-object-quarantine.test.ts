import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GIT_OBJECT_QUARANTINE_DIR_PREFIX } from '../../../shared/git/objects/git-object-quarantine'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { createLocalGitObjectQuarantine } from './local-git-object-quarantine'
import {
  addDanglingRef,
  createPartialCloneFixture,
  packFileCount,
  type PartialCloneFixture
} from './partial-clone.test-fixture'

// Bounds the pre-fix failure: a recursive lazy fetch never ends, and the deadline kills its process group.
const DEADLINE_MS = 3_000

/** The exit status Git ended with, or null when it was killed (deadline, abort) or never ran. */
function exitStatus(outcome: unknown): number | null {
  return typeof outcome === 'object' &&
    outcome !== null &&
    'code' in outcome &&
    typeof outcome.code === 'number'
    ? outcome.code
    : null
}

async function scratchDirs(objects: string): Promise<string[]> {
  return (await readdir(objects)).filter((name) =>
    name.startsWith(GIT_OBJECT_QUARANTINE_DIR_PREFIX)
  )
}

describe.skipIf(process.platform === 'win32')('local Git object quarantine', () => {
  let fixture: PartialCloneFixture | undefined

  afterEach(async () => {
    if (fixture) {
      await rm(fixture.root, { recursive: true, force: true })
      fixture = undefined
    }
  })

  // The two-commit form runs on every Git with --write-tree (2.38+); --merge-base needs 2.40.
  const quarantinedMergeTree = (repo: string, fixtureRepo: PartialCloneFixture) =>
    createLocalGitObjectQuarantine(repo)
      .run((env) =>
        gitExecFileAsync(
          [
            'merge-tree',
            '--write-tree',
            '--name-only',
            '-z',
            '--no-messages',
            fixtureRepo.headOid,
            fixtureRepo.baseOid
          ],
          { cwd: repo, timeout: DEADLINE_MS, env }
        )
      )
      .then(
        (result) => ({ status: 0, stdout: result.stdout }),
        (error: unknown) => ({
          status: exitStatus(error),
          stdout:
            typeof error === 'object' &&
            error !== null &&
            'stdout' in error &&
            typeof error.stdout === 'string'
              ? error.stdout
              : ''
        })
      )

  it('lists conflicts when the blobs are local (control)', async () => {
    fixture = await createPartialCloneFixture()

    const outcome = await quarantinedMergeTree(fixture.server, fixture)

    expect(outcome.status).toBe(1)
    expect(outcome.stdout.split('\0').filter(Boolean).slice(1)).toEqual(['f.txt'])
  })

  it('exits on its own instead of fetching recursively when a ref points at a missing object', async () => {
    fixture = await createPartialCloneFixture()
    await addDanglingRef(fixture.clone)
    const packsBefore = await packFileCount(fixture.clone)

    const outcome = await quarantinedMergeTree(fixture.clone, fixture)

    // A suppressed lazy fetch ends Git with a fatal status; recursion would hit the deadline (no status).
    expect(outcome.status).not.toBeNull()
    expect(outcome.status).not.toBe(0)
    expect(outcome.status).not.toBe(1)
    expect(await packFileCount(fixture.clone)).toBe(packsBefore)
  })

  it.each([
    ['darwin', 0],
    ['win32', 1]
  ] as const)(
    'after a kill on %s, keeps %i scratch store(s) once the tree is reported gone',
    async (platform, kept) => {
      fixture = await createPartialCloneFixture()
      const objects = join(fixture.server, '.git', 'objects')
      const treeGone = Promise.resolve()
      // Cleanup is scheduled as a continuation of the reported termination; capture it to await it.
      const continuations = vi.spyOn(treeGone, 'then')

      await expect(
        createLocalGitObjectQuarantine(fixture.server, {}, platform).run(
          async (_env, observeTermination) => {
            observeTermination(treeGone)
            throw new Error('git timed out.')
          }
        )
      ).rejects.toThrow('timed out')
      await Promise.all(continuations.mock.results.map((result) => result.value))

      // Windows and WSL report termination on root-only evidence, so their store is never removed early.
      expect(await scratchDirs(objects)).toHaveLength(kept)
    }
  )

  it('never downloads missing blobs into the repository', async () => {
    fixture = await createPartialCloneFixture()
    const packsBefore = await packFileCount(fixture.clone)

    const outcome = await quarantinedMergeTree(fixture.clone, fixture)

    expect(outcome.status).not.toBe(1)
    expect(await packFileCount(fixture.clone)).toBe(packsBefore)
  })
})
