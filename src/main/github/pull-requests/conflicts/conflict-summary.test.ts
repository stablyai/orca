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
})
