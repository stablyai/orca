import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createStore, host, OWNER, shown, WT } from './diff-comment-host.test-fixture'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { diffCommentSendKey } from './notes-send-in-flight'

vi.mock('sonner', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }
}))

const reviewedCommit = { commitOid: 'a'.repeat(40), parentOid: 'b'.repeat(40) }
const input: Omit<DiffComment, 'id' | 'createdAt'> = {
  worktreeId: WT,
  filePath: 'sample.ts',
  lineNumber: 1,
  body: 'Review note',
  side: 'modified',
  reviewedCommit
}

describe('authoritative commit provenance for review notes', () => {
  beforeEach(() => {
    host.gate = null
    host.ignoresReviewedCommit = false
  })

  it('shows a note without provenance when an older host saves only its body', async () => {
    host.ignoresReviewedCommit = true
    const store = createStore([])
    const saved = await store.getState().addDiffComment(OWNER, input)

    expect(saved?.body).toBe('Review note')
    expect(saved?.reviewedCommit).toBeUndefined()
    expect(shown(store)[0].reviewedCommit).toBeUndefined()
    expect(host.notes[0].body).toBe('Review note')
    expect(host.notes[0].reviewedCommit).toBeUndefined()
  })

  it('reconciles provenance without rolling back a newer body edit', async () => {
    host.ignoresReviewedCommit = true
    const store = createStore([])
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    host.gate = async () => {
      started.resolve()
      await release.promise
    }
    const saving = store.getState().addDiffComment(OWNER, input)
    await started.promise
    const editing = store.getState().updateDiffComment(OWNER, shown(store)[0].id, 'Edited note')
    release.resolve()

    expect(await saving).not.toBeNull()
    expect(await editing).toBe(true)
    expect(shown(store)[0].body).toBe('Edited note')
    expect(shown(store)[0].reviewedCommit).toBeUndefined()
    expect(host.notes[0].body).toBe('Edited note')
    expect(host.notes[0].reviewedCommit).toBeUndefined()
  })

  it('rolls a refused later edit back to the acknowledged note without provenance', async () => {
    host.ignoresReviewedCommit = true
    const store = createStore([])
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let first = true
    host.gate = async () => {
      if (!first) {
        throw new Error('Synthetic refused write')
      }
      first = false
      started.resolve()
      await release.promise
    }
    const saving = store.getState().addDiffComment(OWNER, input)
    await started.promise
    const editing = store.getState().updateDiffComment(OWNER, shown(store)[0].id, 'Refused edit')
    release.resolve()

    expect(await saving).not.toBeNull()
    expect(await editing).toBe(false)
    expect(shown(store)[0].body).toBe('Review note')
    expect(shown(store)[0].reviewedCommit).toBeUndefined()
    expect(host.notes[0].body).toBe('Review note')
    expect(host.notes[0].reviewedCommit).toBeUndefined()
  })

  it('retains the corrected note when delivery was queued before the legacy host acknowledged it', async () => {
    host.ignoresReviewedCommit = true
    const store = createStore([])
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    host.gate = async (updates) => {
      if (updates.diffComments) {
        started.resolve()
        await release.promise
      }
    }
    const saving = store.getState().addDiffComment(OWNER, input)
    await started.promise
    const delivered = shown(store)[0]
    const capturedKey = diffCommentSendKey(OWNER, delivered)
    const clearing = store.getState().clearDeliveredDiffComments(OWNER, [delivered])
    release.resolve()

    expect(await saving).not.toBeNull()
    expect(await clearing).toBe(true)
    expect(
      shown(store).map(({ body, reviewedCommit, sentAt }) => [body, reviewedCommit, sentAt])
    ).toEqual([['Review note', undefined, undefined]])
    expect(host.notes.map(({ body, reviewedCommit }) => [body, reviewedCommit])).toEqual([
      ['Review note', undefined]
    ])
    expect(diffCommentSendKey(OWNER, shown(store)[0])).not.toBe(capturedKey)
  })

  it('keeps provenance acknowledged by a current host', async () => {
    const store = createStore([])
    const saved = await store.getState().addDiffComment(OWNER, input)

    expect(saved?.reviewedCommit).toEqual(reviewedCommit)
    expect(shown(store)[0].reviewedCommit).toEqual(reviewedCommit)
    expect(host.notes[0].reviewedCommit).toEqual(reviewedCommit)
    expect(await store.getState().clearDeliveredDiffComments(OWNER, [shown(store)[0]])).toBe(true)
    expect(shown(store)).toEqual([])
    expect(host.notes).toEqual([])
  })
})
