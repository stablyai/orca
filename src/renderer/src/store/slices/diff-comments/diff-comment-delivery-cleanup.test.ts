// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiReviewNoteTag } from '#shared/ai-review/ai-review-types'
import { useUnsentReviewText } from '@/lib/source-control/review/comments/use-unsent-review-text'
import { diffCommentEditKey } from './diff-comment-owner'
import { createStore, host, note, OWNER, shown, WT } from './diff-comment-host.test-fixture'

type ToastOptions = { action?: { label: string; onClick: () => void } }
const toastError = vi.hoisted(() => vi.fn<(message: string, options?: ToastOptions) => void>())
const toastDismiss = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: toastError, dismiss: toastDismiss }
}))

describe('removing delivered review notes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    host.ignoresCleanup = false
    host.gate = null
  })
  afterEach(cleanup)

  it('leaves a note edited after delivery sendable when removal fails', async () => {
    const a = note('a')
    const store = createStore([a])
    host.ignoresCleanup = true
    const release = Promise.withResolvers<void>()
    host.gate = async (updates) => {
      if (updates.deliveredDiffCommentSnapshots) {
        await release.promise
      }
    }
    const clearing = store.getState().clearDeliveredDiffComments(OWNER, [a])
    const editing = store.getState().updateDiffComment(OWNER, 'a', 'Edited sample note')
    release.resolve()
    expect(await clearing).toBe(false)
    expect(await editing).toBe(true)
    expect(shown(store)[0].body).toBe('Edited sample note')
    expect(shown(store)[0].sentAt).toBeUndefined()
  })

  it('still rolls back a queued note whose write fails after removal settles', async () => {
    const a = note('a')
    const store = createStore([a])
    const release = Promise.withResolvers<void>()
    host.gate = async (updates) => {
      if (updates.deliveredDiffCommentSnapshots) {
        await release.promise
        return
      }
      if (updates.diffComments?.some((n) => n.body === 'Unsaved sample note')) {
        throw new Error('Sample write refused before commit')
      }
    }
    const clearing = store.getState().clearDeliveredDiffComments(OWNER, [a])
    const adding = store.getState().addDiffComment(OWNER, {
      worktreeId: WT,
      filePath: 'sample.ts',
      lineNumber: 2,
      body: 'Unsaved sample note',
      side: 'modified'
    })
    expect(shown(store).map((n) => n.body)).toEqual([a.body, 'Unsaved sample note'])
    release.resolve()
    expect(await clearing).toBe(true)
    expect(await adding).toBeNull()
    // The refused note is not left on screen as if it were saved.
    expect(shown(store)).toEqual([])
    expect(host.notes).toEqual([])
  })

  it('keeps a later edit when an earlier queued write fails', async () => {
    const a = note('a')
    const store = createStore([a])
    const release = Promise.withResolvers<void>()
    let ordinaryWrites = 0
    host.gate = async (updates) => {
      if (updates.deliveredDiffCommentSnapshots) {
        await release.promise
        return
      }
      ordinaryWrites += 1
      if (ordinaryWrites === 1) {
        throw new Error('Sample write refused before commit')
      }
    }
    const clearing = store.getState().clearDeliveredDiffComments(OWNER, [a])
    const adding = store.getState().addDiffComment(OWNER, {
      worktreeId: WT,
      filePath: 'sample.ts',
      lineNumber: 2,
      body: 'Unsaved sample note',
      side: 'modified'
    })
    const added = shown(store).find((n) => n.body === 'Unsaved sample note')
    expect(added).toBeDefined()
    // A user edit after the queued write: rollback must not undo it.
    const editing = store.getState().updateDiffComment(OWNER, added!.id, 'Later sample edit')
    release.resolve()
    await clearing
    await adding
    await editing
    expect(shown(store).map((n) => n.body)).toEqual(['Later sample edit'])
    expect(host.notes.map((n) => n.body)).toEqual(['Later sample edit'])
  })

  it('keeps a note edited after the send captured it, and removes the rest', async () => {
    const [a, b] = [note('a'), note('b')]
    const store = createStore([a, b])
    expect(await store.getState().updateDiffComment(OWNER, 'a', 'Edited mid-send')).toBe(true)

    expect(await store.getState().clearDeliveredDiffComments(OWNER, [a, b])).toBe(true)

    expect(shown(store).map((n) => [n.id, n.body, n.sentAt])).toEqual([
      ['a', 'Edited mid-send', undefined]
    ])
    expect(host.notes.map((n) => n.body)).toEqual(['Edited mid-send'])
  })
  it('keeps a note edited while the cleanup of its joined findings waited, without them', async () => {
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't',
      also: [{ reviewerId: 'y', reviewerLabel: 'Y', severity: 'nit', title: 'u', body: 'Joined' }]
    }
    const sent = { ...note('a'), aiReview: tag }
    const store = createStore([sent])
    const release = Promise.withResolvers<void>()
    host.gate = async (updates) => {
      if (updates.deliveredDiffCommentSnapshots) {
        await release.promise
      }
    }
    const clearing = store.getState().clearDeliveredDiffComments(OWNER, [sent])
    const editing = store.getState().updateDiffComment(OWNER, 'a', 'Edited after send')
    release.resolve()
    await clearing
    expect(await editing).toBe(true)

    const kept = (notes: typeof host.notes) =>
      notes.map((n) => [n.id, n.body, n.sentAt, n.aiReview?.also ?? []])
    expect(kept(shown(store))).toEqual([['a', 'Edited after send', undefined, []]])
    expect(kept(host.notes)).toEqual(kept(shown(store)))
  })
  it.each([
    ['joined only on the host', false],
    ['joined before the cleanup was asked, then handed over', true]
  ])('keeps a note edited while the cleanup waited with a finding %s, once', async (_, early) => {
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't'
    }
    const z = {
      reviewerId: 'z',
      reviewerLabel: 'Z',
      severity: 'nit',
      title: 'u',
      body: 'Joined'
    } as const
    const sent = { ...note('a'), aiReview: tag }
    const store = createStore([early ? { ...sent, aiReview: { ...tag, also: [z] } } : sent])
    const release = Promise.withResolvers<void>()
    host.gate = async (updates) => {
      if (updates.deliveredDiffCommentSnapshots) {
        if (!early) {
          host.notes = [
            { ...sent, body: 'Edited elsewhere', updatedAt: 1, aiReview: { ...tag, also: [z] } }
          ]
        }
        await release.promise
      }
    }
    const clearing = store.getState().clearDeliveredDiffComments(OWNER, [sent])
    const editing = store.getState().updateDiffComment(OWNER, 'a', 'Edited here')
    release.resolve()
    await clearing
    expect(await editing).toBe(true)

    const kept = (notes: typeof host.notes) =>
      notes.map((n) => [n.id, n.body, n.aiReview?.also?.map((entry) => entry.body) ?? []]).sort()
    const expected = early
      ? [
          ['a', 'Edited here', []],
          ['a:1', 'Joined', []]
        ]
      : [['a', 'Edited here', ['Joined']]]
    expect(kept(shown(store))).toEqual(expected)
    expect(kept(host.notes)).toEqual(expected)
  })
  it('does not bring back a finding withdrawn on the host while the cleanup waited', async () => {
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't'
    }
    const z = {
      reviewerId: 'z',
      reviewerLabel: 'Z',
      severity: 'nit',
      title: 'u',
      body: 'Joined'
    } as const
    const sent = { ...note('a'), aiReview: tag }
    const store = createStore([{ ...sent, aiReview: { ...tag, also: [z] } }])
    const release = Promise.withResolvers<void>()
    host.gate = async (updates) => {
      if (updates.deliveredDiffCommentSnapshots) {
        // Another client edited the note and Z's rerun withdrew its joined finding.
        host.notes = [{ ...sent, body: 'Edited elsewhere', updatedAt: 1 }]
        await release.promise
      }
    }
    const clearing = store.getState().clearDeliveredDiffComments(OWNER, [sent])
    const editing = store.getState().updateDiffComment(OWNER, 'a', 'Edited here')
    release.resolve()
    await clearing
    expect(await editing).toBe(true)

    const kept = (notes: typeof host.notes) =>
      notes.map((n) => [n.id, n.body, n.aiReview?.also?.map((entry) => entry.body) ?? []])
    expect(kept(shown(store))).toEqual([['a', 'Edited here', []]])
    expect(kept(host.notes)).toEqual(kept(shown(store)))
  })
  it('shows the finding the host handed over from a note a reviewer joined after capture', async () => {
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't'
    }
    const captured = { ...note('a'), aiReview: tag }
    const joinedTag: AiReviewNoteTag = {
      ...tag,
      also: [{ reviewerId: 'y', reviewerLabel: 'Y', severity: 'nit', title: 'u', body: 'Joined' }]
    }
    const store = createStore([{ ...captured, aiReview: joinedTag }, note('b')])

    expect(await store.getState().clearDeliveredDiffComments(OWNER, [captured])).toBe(true)

    expect(shown(store).map((n) => [n.id, n.body, n.aiReview?.reviewerId])).toEqual([
      ['a:1', 'Joined', 'y'],
      ['b', 'Sample note b', undefined]
    ])
    expect(shown(store)).toEqual(host.notes)
  })

  it('keeps a delivered finding out of Send but a joined one sendable when removal fails', async () => {
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't'
    }
    const captured = { ...note('a'), aiReview: tag }
    const joinedTag: AiReviewNoteTag = {
      ...tag,
      also: [{ reviewerId: 'y', reviewerLabel: 'Y', severity: 'nit', title: 'u', body: 'Joined' }]
    }
    const store = createStore([{ ...captured, aiReview: joinedTag }])
    host.gate = async (updates) => {
      if (updates.deliveredDiffCommentSnapshots) {
        throw new Error('Sample removal refused')
      }
    }

    expect(await store.getState().clearDeliveredDiffComments(OWNER, [captured])).toBe(false)

    expect(shown(store).map((n) => [n.id, n.body, n.sentAt, n.aiReview?.reviewerId])).toEqual([
      ['a:1', 'Joined', undefined, 'y']
    ])
  })

  it('shows the host’s later note of a cleaned note’s chain', async () => {
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't'
    }
    const stale = { ...note('n'), aiReview: tag }
    const handOver = { root: 'n', from: 'n:1', count: 2, reviewerIds: ['z'] }
    const later = { ...note('n:2', 'Later'), aiReview: { ...tag, reviewerId: 'z', handOver } }
    const store = createStore([stale])
    host.notes = [later]

    expect(await store.getState().clearDeliveredDiffComments(OWNER, [stale])).toBe(true)

    expect(shown(store).map((n) => n.id)).toEqual(['n:2'])
  })

  it.each(['deleteDiffComment', 'deleteDiffCommentsByIds'] as const)(
    'does not bring back a successor removed by %s while the cleanup waited',
    async (remove) => {
      const tag: AiReviewNoteTag = {
        runId: 'r',
        reviewerId: 'x',
        reviewerLabel: 'X',
        severity: 'nit',
        title: 't'
      }
      const sent = { ...note('n'), aiReview: tag }
      const handOver = { root: 'n', from: 'n', count: 1, reviewerIds: ['y'] }
      const successor = {
        ...note('n:1', 'Joined'),
        aiReview: { ...tag, reviewerId: 'y', handOver }
      }
      const store = createStore([sent, successor])
      const release = Promise.withResolvers<void>()
      host.gate = async (updates) => {
        if (updates.deliveredDiffCommentSnapshots) {
          await release.promise
        }
      }
      const clearing = store.getState().clearDeliveredDiffComments(OWNER, [sent])
      const removing =
        remove === 'deleteDiffComment'
          ? store.getState().deleteDiffComment(OWNER, 'n:1')
          : store.getState().deleteDiffCommentsByIds(OWNER, ['n:1'])
      release.resolve()
      await clearing
      await removing
      expect(shown(store)).toEqual([])
      expect(host.notes).toEqual([])
    }
  )

  it('keeps a note whose edit box holds unsaved text, marked sent, and removes the rest', async () => {
    const [a, b] = [note('a'), note('b')]
    const store = createStore([a, b])
    const editBox = renderHook(() => useUnsentReviewText(diffCommentEditKey(OWNER, a.id)))
    act(() => editBox.result.current.setBody('Sample note a, still being typed'))

    expect(await store.getState().clearDeliveredDiffComments(OWNER, [a, b])).toBe(true)

    expect(shown(store).map((n) => [n.id, n.body, n.sentAt])).toEqual([
      ['a', a.body, expect.any(Number)]
    ])
    expect(host.notes.map((n) => [n.id, n.sentAt])).toEqual([['a', expect.any(Number)]])
    expect(await store.getState().updateDiffComment(OWNER, 'a', 'Sample note a, edited')).toBe(true)
    expect(shown(store).map((n) => [n.body, n.sentAt])).toEqual([
      ['Sample note a, edited', undefined]
    ])
    act(() => editBox.result.current.discard())
  })

  it('keeps a joined note whose edit box holds unsaved text, marked sent, and the joined finding sendable', async () => {
    const tag: AiReviewNoteTag = {
      runId: 'r',
      reviewerId: 'x',
      reviewerLabel: 'X',
      severity: 'nit',
      title: 't'
    }
    const captured = { ...note('n'), aiReview: tag }
    const joined = {
      ...captured,
      aiReview: {
        ...tag,
        also: [{ reviewerId: 'y', reviewerLabel: 'Y', severity: 'nit', title: 'u', body: 'Joined' }]
      }
    } satisfies typeof captured
    const b = note('b')
    const store = createStore([joined, b])
    const editBox = renderHook(() => useUnsentReviewText(diffCommentEditKey(OWNER, 'n')))
    act(() => editBox.result.current.setBody('Sample note n, still being typed'))

    // Removing b is queued behind the sent mark of n.
    expect(await store.getState().clearDeliveredDiffComments(OWNER, [captured, b])).toBe(true)

    const kept = (notes: typeof host.notes) =>
      notes.map((n) => [n.id, n.body, n.sentAt !== undefined, n.aiReview?.also?.length ?? 0])
    expect(kept(shown(store))).toEqual([
      ['n', captured.body, true, 0],
      ['n:1', 'Joined', false, 0]
    ])
    expect(kept(host.notes)).toEqual(kept(shown(store)))
    act(() => editBox.result.current.discard())
  })

  it('keeps wording another client saved when the note it marks sent is being edited here', async () => {
    const [a, b] = [note('a'), note('b')]
    const store = createStore([a, b])
    const editBox = renderHook(() => useUnsentReviewText(diffCommentEditKey(OWNER, a.id)))
    act(() => editBox.result.current.setBody('Sample note a, still being typed'))
    host.notes = [{ ...a, body: 'Reworded on another device' }, b]

    // Removing b is queued behind the sent mark of a.
    expect(await store.getState().clearDeliveredDiffComments(OWNER, [a, b])).toBe(true)

    expect(host.notes.map((n) => [n.body, n.sentAt])).toEqual([
      ['Reworded on another device', undefined]
    ])
    act(() => editBox.result.current.discard())
  })
})
