import { describe, expect, it } from 'vitest'
import { buildTabFolderBuckets, UNGROUPED_BUCKET } from './tab-folder-buckets'
import { droppedTabFolderId, shownTabFolderBuckets, shownTabFolderId } from './tab-folder-shown-row'

const folders = [
  { id: 'f1', name: 'Build', tabIds: ['b', 'c'] },
  { id: 'f2', name: 'Docs', tabIds: ['e'] }
]

describe('tab folder buckets', () => {
  it('shows only the active tab bucket and keeps pinned tabs', () => {
    const order = ['p', 'a', 'b', 'c', 'd', 'e']
    const pinned = new Set(['p'])
    const inFolder = buildTabFolderBuckets(order, pinned, folders, 'c')!
    expect(inFolder.activeKey).toBe('f1')
    expect([...inFolder.hidden].sort()).toEqual(['a', 'd', 'e'])
    expect(inFolder.buckets.map((bucket) => bucket.key)).toEqual(['f1', 'f2', UNGROUPED_BUCKET])

    const ungrouped = buildTabFolderBuckets(order, pinned, folders, 'd')!
    expect(ungrouped.activeKey).toBe(UNGROUPED_BUCKET)
    expect([...ungrouped.hidden].sort()).toEqual(['b', 'c', 'e'])

    // A pinned active tab hides no ungrouped tab; with none ungrouped the first folder shows.
    expect(buildTabFolderBuckets(order, pinned, folders, 'p')!.activeKey).toBe(UNGROUPED_BUCKET)
    expect(buildTabFolderBuckets(['p', 'b', 'c', 'e'], pinned, folders, 'p')!.activeKey).toBe('f1')
    expect(buildTabFolderBuckets(order, pinned, [], 'a')).toBeNull()
  })

  it('reads the row the strip shows from the store, whichever tab a command names', () => {
    const tab = (id: string, isPinned = false) => ({ id, groupId: 'g', isPinned })
    const state = (activeTabId: string, enabled = true) => ({
      settings: { tabFoldersEnabled: enabled },
      groupsByWorktree: {
        w: [{ id: 'g', activeTabId, tabOrder: ['p', 'a', 'b', 'c'], folders: [folders[0]!] }]
      },
      unifiedTabsByWorktree: { w: [tab('p', true), tab('a'), tab('b'), tab('c')] }
    })
    // Build shows with a pinned tab beside it: the hidden ungrouped tab is out of reach.
    const build = shownTabFolderBuckets(state('b'), 'w', 'g')!
    expect([...build.hidden]).toEqual(['a'])
    expect(shownTabFolderId(state('b'), 'w', 'g')).toBe('f1')
    expect(shownTabFolderId(state('a'), 'w', 'g')).toBeNull()
    expect(shownTabFolderBuckets(state('b', false), 'w', 'g')).toBeNull()
    // A drop takes the row it lands in; with the setting off, the tab keeps its own folder.
    expect(droppedTabFolderId(state('b'), 'w', 'a', 'g')).toEqual({ tabFolderId: 'f1' })
    expect(droppedTabFolderId(state('a'), 'w', 'c', 'g')).toEqual({ tabFolderId: null })
    expect(droppedTabFolderId(state('a', false), 'w', 'c', 'g')).toEqual({ tabFolderId: 'f1' })
    expect(droppedTabFolderId(state('a', false), 'w', 'c', 'other')).toEqual({ tabFolderId: null })
    expect(droppedTabFolderId(state('a'), 'w', 'a', 'other')).toEqual({})
  })
})
