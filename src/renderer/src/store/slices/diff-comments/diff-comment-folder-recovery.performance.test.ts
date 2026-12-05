import { describe, expect, it, vi } from 'vitest'
import {
  createFolderStore,
  folder,
  FOLDER_KEY,
  FOLDER_OWNER,
  folderWorkspaces,
  host,
  note
} from './diff-comment-host.test-fixture'

vi.mock('sonner', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }
}))

const otherFolders = (count: number) =>
  Array.from({ length: count }, (_, i) => folder([note(`n${i}`)], `other-${i}`))

// #52689: a folder's recovery read after a failed save fetches that one folder, not the whole catalog.
describe('folder review-note recovery read', () => {
  it.each([50, 500])('reads one folder row with %i other folders listed', async (count) => {
    host.otherFolders = otherFolders(count)
    const store = createFolderStore([note('a', undefined, FOLDER_KEY)])
    vi.clearAllMocks()
    host.dropNextAck = true
    await expect(store.getState().updateDiffComment(FOLDER_OWNER, 'a', 'First edit')).resolves.toBe(
      false
    )

    await expect(
      store.getState().updateDiffComment(FOLDER_OWNER, 'a', 'Second edit')
    ).resolves.toBe(true)

    const reads = folderWorkspaces.mergeDiffComments.mock.calls.flatMap(([request], index) =>
      request.mode === 'read' ? [folderWorkspaces.mergeDiffComments.mock.results[index].value] : []
    )
    expect(reads).toHaveLength(1)
    expect(await reads[0]).toMatchObject({
      outcome: 'read',
      folderWorkspaceId: 'folder-1',
      snapshot: [expect.objectContaining({ id: 'a' })]
    })
    expect(folderWorkspaces.get).not.toHaveBeenCalled()
    expect(folderWorkspaces.list).not.toHaveBeenCalled()
  })

  it('leaves no recovery read behind for a copy a catalog replacement dropped', async () => {
    host.otherFolders = []
    const store = createFolderStore([note('a', undefined, FOLDER_KEY)])
    host.dropNextAck = true
    await store.getState().updateDiffComment(FOLDER_OWNER, 'a', 'First edit')

    store.setState({ folderWorkspaces: [] })
    store.setState({ folderWorkspaces: [folder(host.notes)] })
    vi.clearAllMocks()
    await store.getState().updateDiffComment(FOLDER_OWNER, 'a', 'Second edit')

    expect(folderWorkspaces.get).not.toHaveBeenCalled()
    expect(
      folderWorkspaces.mergeDiffComments.mock.calls.filter(([request]) => request.mode === 'read')
    ).toEqual([])
  })
})
