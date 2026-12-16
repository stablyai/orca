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
})
