import { execFileSync } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createPartialCloneFixture,
  packFileCount,
  type PartialCloneFixture
} from '../../../git/objects/partial-clone.test-fixture'
import { getPRConflictSummary, setPRConflictSummaryRemoteFetches } from './conflict-summary'

describe.skipIf(process.platform === 'win32')('PR conflict summary in a partial clone', () => {
  let fixture: PartialCloneFixture | undefined

  afterEach(async () => {
    if (fixture) {
      await rm(fixture.root, { recursive: true, force: true })
      fixture = undefined
    }
  })

  it('never fetches blobs the clone lacks for a background preview', async () => {
    fixture = await createPartialCloneFixture()
    setPRConflictSummaryRemoteFetches({
      refreshRemoteTrackingBaseForPreview: async () => ({ ok: true })
    })
    const packsBefore = await packFileCount(fixture.clone)

    const summary = await getPRConflictSummary(
      fixture.clone,
      'main',
      fixture.baseOid,
      fixture.headOid
    )

    // Without the blobs Git cannot list conflicts offline, so the preview has no summary.
    expect(summary).toBeUndefined()
    expect(await packFileCount(fixture.clone)).toBe(packsBefore)
  })

  it('lists conflicts offline when the blobs are local', async () => {
    fixture = await createPartialCloneFixture()
    setPRConflictSummaryRemoteFetches({
      refreshRemoteTrackingBaseForPreview: async () => ({ ok: true })
    })

    const summary = await getPRConflictSummary(
      fixture.server,
      'main',
      fixture.baseOid,
      fixture.headOid
    )

    // merge-tree exits 1 on a conflict; that complete output is the list.
    expect(summary?.files).toEqual(['f.txt'])
  })

  it("compares a fork's PR with the base branch of the PR's own repository", async () => {
    fixture = await createPartialCloneFixture()
    const { server, mergeBase, baseOid, headOid } = fixture
    const git = (...args: string[]) => execFileSync('git', args, { cwd: server })
    git('remote', 'add', 'origin', 'https://github.com/contributor/app.git')
    git('remote', 'add', 'project', 'https://github.com/acme/app.git')
    git('update-ref', 'refs/remotes/origin/main', mergeBase)
    git('update-ref', 'refs/remotes/project/main', baseOid)
    setPRConflictSummaryRemoteFetches({
      refreshRemoteTrackingBaseForPreview: async () => ({ ok: true })
    })

    const summary = await getPRConflictSummary(
      server,
      'main',
      baseOid,
      headOid,
      {},
      { owner: 'acme', repo: 'app', host: 'github.com' }
    )

    expect(summary).toMatchObject({ baseRemote: 'project', commitsBehind: 1, files: ['f.txt'] })
  })
})
