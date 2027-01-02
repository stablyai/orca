import { expect, it } from 'vitest'
import {
  arrangeFolders,
  countHiddenFolderMembers,
  moveToFolder,
  readFolderLayout
} from './bot-sidebar-folders'

it('keeps a disconnected host’s placement through a partial roster move and reload', () => {
  const saved = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'work', name: 'Work', icon: 'Box', folded: true, keys: ['peer/a', 'local/a'] },
        { id: 'home', name: 'Home', icon: 'Star', folded: false, keys: ['local/b', 'local/c'] }
      ],
      loose: []
    })
  )
  const moved = moveToFolder(saved, ['local/a', 'local/b'], { folder: 'home' })
  const restored = readFolderLayout(JSON.stringify(moved))
  const roster = ['local/a', 'peer/a', 'local/b', 'local/c'].map((id) => ({ id }))
  const { rows } = arrangeFolders(roster, restored, true)
  expect(rows.map((row) => row.id)).toEqual([
    'folder:work',
    'folder:home',
    'local/b',
    'local/c',
    'local/a'
  ])
  expect(restored.folders[0]?.keys).toEqual(['peer/a'])
})

it('does not refile a bot when another window has moved its drop target', () => {
  const layout = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'work', name: 'Work', keys: ['local/a'] },
        { id: 'home', name: 'Home', keys: ['peer/b'] }
      ]
    })
  )
  const moved = moveToFolder(layout, ['peer/b'], { folder: 'work' })
  const stale = moveToFolder(moved, ['local/a'], { folder: 'home', relativeTo: 'peer/b' })
  expect(stale.folders.map((f) => f.keys)).toEqual([['local/a', 'peer/b'], []])
})

it('counts hidden saved folder members across folded, partial, and stale-key states', () => {
  const layout = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'all-hidden-folded', name: 'Folded', folded: true, keys: ['local/a', 'local/b'] },
        {
          id: 'partial-open',
          name: 'Partial',
          folded: false,
          keys: ['local/c', 'local/d', 'local/stale']
        },
        { id: 'stale-only', name: 'Stale', folded: true, keys: ['local/deleted', 'peer/offline'] }
      ],
      loose: []
    })
  )
  const savedIds = new Set(['local/a', 'local/b', 'local/c', 'local/d'])
  // Only local/c passes active sidebar filters (e.g. Hide sleeping bots).
  const { rows } = arrangeFolders([{ id: 'local/c' }], layout, true)
  const folderRow = (id: string) => {
    const row = rows.find((entry) => 'folder' in entry && entry.folder.id === id)
    if (!row || !('folder' in row)) {
      throw new Error(`Missing folder row ${id}`)
    }
    return row
  }

  const folded = folderRow('all-hidden-folded')
  expect(folded.members).toEqual([])
  expect(countHiddenFolderMembers(folded.folder, folded.members, savedIds)).toBe(2)

  const partial = folderRow('partial-open')
  expect(partial.members.map((member) => member.id)).toEqual(['local/c'])
  expect(countHiddenFolderMembers(partial.folder, partial.members, savedIds)).toBe(1)

  const staleOnly = folderRow('stale-only')
  expect(staleOnly.members).toEqual([])
  expect(countHiddenFolderMembers(staleOnly.folder, staleOnly.members, savedIds)).toBe(0)

  // Duplicate keys in an unnormalized folder do not inflate the hidden count.
  expect(countHiddenFolderMembers({ keys: ['local/a', 'local/a'] }, [], savedIds)).toBe(1)
})
