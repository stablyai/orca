import { beforeEach, describe, expect, it, vi } from 'vitest'
import { host, OWNER, WT, createDetectedStore, hiddenShown } from './diff-comment-host.test-fixture'
import { installDiffCommentFailureOwnerRetirement } from './diff-comment-failure-owners'

describe('review notes on a hidden external checkout', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    host.ignoresCleanup = false
    host.gate = null
  })

  it('saves, edits and deletes a note on the detected row and sends it to the host', async () => {
    const store = createDetectedStore([])
    installDiffCommentFailureOwnerRetirement(store)

    const added = await store.getState().addDiffComment(OWNER, {
      worktreeId: WT,
      filePath: 'sample.ts',
      lineNumber: 2,
      body: 'Hidden checkout note',
      side: 'modified'
    })
    expect(added).not.toBeNull()
    expect(hiddenShown(store).map((c) => c.body)).toEqual(['Hidden checkout note'])
    await vi.waitFor(() => expect(host.notes.map((c) => c.body)).toEqual(['Hidden checkout note']))

    expect(await store.getState().updateDiffComment(OWNER, added!.id, 'Edited hidden note')).toBe(
      true
    )
    expect(hiddenShown(store).map((c) => c.body)).toEqual(['Edited hidden note'])
    await vi.waitFor(() => expect(host.notes.map((c) => c.body)).toEqual(['Edited hidden note']))

    await store.getState().deleteDiffComment(OWNER, added!.id)
    expect(hiddenShown(store)).toEqual([])
    await vi.waitFor(() => expect(host.notes).toEqual([]))
  })

  it('rolls back the detected row when the host write fails', async () => {
    const existing = {
      id: 'existing',
      worktreeId: WT,
      filePath: 'sample.ts',
      lineNumber: 1,
      body: 'Existing note',
      createdAt: 1,
      side: 'modified' as const
    }
    const store = createDetectedStore([existing])
    installDiffCommentFailureOwnerRetirement(store)
    host.gate = async (updates) => {
      if (updates.diffComments?.some((n) => n.body === 'Refused hidden note')) {
        throw new Error('Sample write refused before commit')
      }
    }

    const added = await store.getState().addDiffComment(OWNER, {
      worktreeId: WT,
      filePath: 'sample.ts',
      lineNumber: 2,
      body: 'Refused hidden note',
      side: 'modified'
    })
    expect(added).toBeNull()
    expect(hiddenShown(store).map((c) => c.body)).toEqual(['Existing note'])
  })
})
