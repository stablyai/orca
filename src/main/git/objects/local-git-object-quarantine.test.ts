import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { GitCommandTimeoutError } from '../../../shared/git/commands/git-command-timeout'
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

describe.skipIf(process.platform === 'win32')('local Git object quarantine', () => {
  let fixture: PartialCloneFixture | undefined

  afterEach(async () => {
    if (fixture) {
      await rm(fixture.root, { recursive: true, force: true })
      fixture = undefined
    }
  })

  const quarantinedMergeTree = (repo: PartialCloneFixture) =>
    createLocalGitObjectQuarantine(repo.clone).run((env) =>
      gitExecFileAsync(
        [
          'merge-tree',
          '--write-tree',
          '--name-only',
          '-z',
          '--no-messages',
          '--merge-base',
          repo.mergeBase,
          repo.headOid,
          repo.baseOid
        ],
        { cwd: repo.clone, timeout: DEADLINE_MS, ...(env ? { env } : {}) }
      )
    )

  it('fails fast instead of fetching recursively when a ref points at a missing object', async () => {
    fixture = await createPartialCloneFixture()
    await addDanglingRef(fixture.clone)

    const error = await quarantinedMergeTree(fixture).then(
      () => null,
      (failure: unknown) => failure
    )

    expect(error).not.toBeNull()
    expect(error).not.toBeInstanceOf(GitCommandTimeoutError)
    expect(error).toMatchObject({
      stderr: expect.stringMatching(/lazy fetching disabled|not allowed/)
    })
  })

  it('never downloads missing blobs into the repository', async () => {
    fixture = await createPartialCloneFixture()
    const packsBefore = await packFileCount(fixture.clone)

    await quarantinedMergeTree(fixture).catch(() => undefined)

    expect(await packFileCount(fixture.clone)).toBe(packsBefore)
  })
})
