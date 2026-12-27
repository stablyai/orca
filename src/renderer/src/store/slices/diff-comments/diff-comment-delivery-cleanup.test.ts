import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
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

  it('keeps delivered notes on the host without marking edits made during the send', async () => {
    const first = note('a')
    const second = note('b')
    const store = createStore([first, second])
    store.setState({ settings: { ...getDefaultSettings('/work'), keepSentReviewNotes: true } })
    await store.getState().updateDiffComment(OWNER, 'b', 'Revised before delivery')
    expect(await store.getState().clearDeliveredDiffComments(OWNER, [first, second])).toBe(true)
    expect(host.notes).toMatchObject([
      { id: 'a', body: 'Sample note a', sentAt: expect.any(Number) },
      { id: 'b', body: 'Revised before delivery' }
    ])
    expect(host.notes[1].sentAt).toBeUndefined()
    await store.getState().updateDiffComment(OWNER, 'a', 'Revised after delivery')
    expect(host.notes[0].sentAt).toBeUndefined()
  })

  it('does not replace a newer host revision when saving a sent mark', async () => {
    const submitted = note('a')
    const store = createStore([submitted])
    store.setState({ settings: { ...getDefaultSettings('/work'), keepSentReviewNotes: true } })
    host.notes = [note('a', 'Revised in a second window')]
    await store.getState().clearDeliveredDiffComments(OWNER, [submitted])
    expect(shown(store)[0].body).toBe('Revised in a second window')
    expect(shown(store)[0].sentAt).toBeUndefined()
    expect(host.notes[0].body).toBe('Revised in a second window')
    expect(host.notes[0].sentAt).toBeUndefined()
  })

  it('keeps a delivered revision out of the next batch if saving the receipt fails', async () => {
    const submitted = note('a')
    const store = createStore([submitted])
    store.setState({ settings: { ...getDefaultSettings('/work'), keepSentReviewNotes: true } })
    host.gate = async () => {
      throw new Error('Host unreachable')
    }
    expect(await store.getState().clearDeliveredDiffComments(OWNER, [submitted])).toBe(false)
    expect(shown(store)[0].sentAt).toEqual(expect.any(Number))
    expect(host.notes[0].sentAt).toBeUndefined()
    host.gate = null
    await store.getState().updateDiffComment(OWNER, 'a', 'Revised after reconnect')
    expect(shown(store)[0].sentAt).toBeUndefined()
  })

  it('keeps a re-queued note unsent when a stale window saves another edit', async () => {
    const notes = [{ ...note('a'), sentAt: 12 }, note('b')]
    const stale = createStore(notes)
    const editor = createStore(notes)
    await editor.getState().updateDiffComment(OWNER, 'a', 'Temporary revision')
    await editor.getState().updateDiffComment(OWNER, 'a', 'Sample note a')
    expect(host.notes[0].sentAt).toBeUndefined()
    expect(await stale.getState().updateDiffComment(OWNER, 'b', 'Independent edit')).toBe(true)
    expect(host.notes[0].body).toBe('Sample note a')
    expect(host.notes[0].sentAt).toBeUndefined()
    expect(host.notes[1].body).toBe('Independent edit')
  })

  it('retries a local-only receipt on the next successful edit of another note', async () => {
    const first = note('a')
    const store = createStore([first, note('b')])
    store.setState({ settings: { ...getDefaultSettings('/work'), keepSentReviewNotes: true } })
    host.gate = async () => {
      throw new Error('Receipt refused')
    }
    expect(await store.getState().clearDeliveredDiffComments(OWNER, [first])).toBe(false)
    const receipt = shown(store)[0].sentAt
    expect(receipt).toEqual(expect.any(Number))
    expect(host.notes[0].sentAt).toBeUndefined()
    host.gate = null
    expect(await store.getState().updateDiffComment(OWNER, 'b', 'Next edit')).toBe(true)
    expect(host.notes[0].sentAt).toBe(receipt)
    expect(host.notes[1].body).toBe('Next edit')
  })

  it('rolls back a rejected edit without losing the local receipt when both writes fail', async () => {
    const delivered = note('a')
    const original = note('b')
    const store = createStore([delivered, original])
    store.setState({ settings: { ...getDefaultSettings('/work'), keepSentReviewNotes: true } })
    const release = Promise.withResolvers<void>()
    host.gate = async () => {
      await release.promise
      throw new Error('Host unreachable')
    }
    const receipt = store.getState().clearDeliveredDiffComments(OWNER, [delivered])
    const edit = store.getState().updateDiffComment(OWNER, 'b', 'Rejected edit')
    expect(shown(store)[1].body).toBe('Rejected edit')
    release.resolve()
    expect(await receipt).toBe(false)
    expect(await edit).toBe(false)
    expect(shown(store)[0].sentAt).toEqual(expect.any(Number))
    expect(shown(store)[1]).toEqual(original)
    expect(host.notes).toEqual([delivered, original])
  })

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
})
