import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createFolderStore,
  FOLDER_KEY,
  FOLDER_OWNER,
  host,
  note
} from './diff-comment-host.test-fixture'

vi.mock('sonner', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }
}))

describe('folder review notes after a write that landed without an answer', () => {
  beforeEach(() => {
    host.otherFolders = []
  })

  it("keeps another client's note when this copy saves again", async () => {
    const store = createFolderStore([note('a', undefined, FOLDER_KEY)])

    host.dropNextAck = true
    const first = store.getState().updateDiffComment(FOLDER_OWNER, 'a', 'First edit')
    await expect(first).resolves.toBe(false)
    expect(host.notes.map((n) => n.body)).toEqual(['First edit'])

    // A peer adds its own note with a correct base.
    host.notes = [...host.notes, note('b', undefined, FOLDER_KEY)]

    const second = store.getState().updateDiffComment(FOLDER_OWNER, 'a', 'Second edit')
    await expect(second).resolves.toBe(true)
    expect(host.notes.map((n) => [n.id, n.body])).toEqual([
      ['a', 'Second edit'],
      ['b', 'Sample note b']
    ])
  })

  it("keeps another client's edit and delete of notes this copy did not change", async () => {
    const store = createFolderStore(['a', 'b', 'c'].map((id) => note(id, undefined, FOLDER_KEY)))

    host.dropNextAck = true
    await store.getState().updateDiffComment(FOLDER_OWNER, 'c', 'First edit')

    host.notes = host.notes.flatMap((n) => {
      if (n.id === 'b') {
        return []
      }
      return n.id === 'a' ? [{ ...n, body: 'Peer edit' }] : [n]
    })

    const second = store.getState().updateDiffComment(FOLDER_OWNER, 'c', 'Second edit')
    await expect(second).resolves.toBe(true)
    expect(host.notes.map((n) => [n.id, n.body])).toEqual([
      ['a', 'Peer edit'],
      ['c', 'Second edit']
    ])
  })

  it("keeps another client's delete of a note whose file is renamed here", async () => {
    const renamed = { ...note('b', undefined, FOLDER_KEY), source: 'markdown' as const }
    const store = createFolderStore([note('a', undefined, FOLDER_KEY), renamed])

    host.dropNextAck = true
    await store.getState().updateDiffComment(FOLDER_OWNER, 'a', 'First edit')
    host.notes = host.notes.filter((n) => n.id !== 'b')

    store.getState().moveMarkdownReviewNotes(FOLDER_OWNER, () => 'renamed.md')
    await store.getState().updateDiffComment(FOLDER_OWNER, 'a', 'Second edit')
    expect(host.notes.map((n) => [n.id, n.body])).toEqual([['a', 'Second edit']])
  })

  it("undoes this copy's own landed edit and delete, which it showed as failed", async () => {
    const store = createFolderStore(['a', 'b', 'c'].map((id) => note(id, undefined, FOLDER_KEY)))

    host.dropNextAck = true
    await store.getState().updateDiffComment(FOLDER_OWNER, 'a', 'Failed edit')
    // The host answers with its own key order, which must not read as another client's edit.
    host.notes = host.notes.map(({ id, ...rest }) => ({ ...rest, id }))
    host.dropNextAck = true
    await store.getState().deleteDiffComment(FOLDER_OWNER, 'b')
    expect(host.notes.map((n) => n.id)).toEqual(['a', 'c'])

    await store.getState().updateDiffComment(FOLDER_OWNER, 'c', 'Saved edit')
    expect(new Map(host.notes.map((n) => [n.id, n.body]))).toEqual(
      new Map([
        ['a', 'Sample note a'],
        ['b', 'Sample note b'],
        ['c', 'Saved edit']
      ])
    )
  })
})
