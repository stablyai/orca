import { expect, it } from 'vitest'
import {
  arrangeFolders,
  deleteBotFolder,
  moveToFolder,
  readFolderLayout,
  reorderFolder,
  snapshotVisibleOrder
} from './bot-sidebar-folders'
import { applyFolderReorderDrop } from './bot-folder-reorder-drop'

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

it('restores legacy and custom folder marks without loading external images', () => {
  const icons = [
    'Telescope',
    { type: 'letters', text: 'PD' },
    { type: 'emoji', emoji: '🚀' },
    { type: 'image', source: 'github', src: 'https://github.com/example.png' }
  ]
  const folders = icons.map((icon, i) => ({
    id: String(i),
    name: String(i),
    icon,
    keys: [],
    color: '#f90'
  }))
  const restored = readFolderLayout(JSON.stringify({ folders, loose: [] }))
  expect(restored.folders.map((f) => f.icon)).toEqual([
    'Telescope',
    { type: 'letters', text: 'PD' },
    { type: 'emoji', emoji: '🚀' },
    'Layers'
  ])
  expect(restored.folders[1]?.color).toBe('#ff9900')
})

it('keeps manual top-level order editable after deleting the last folder and reloading', () => {
  const ids = ['a', 'b', 'c']
  const entries = ids.map((id) => ({ id }))
  const layout = {
    folders: [{ id: 'work', name: 'Work', icon: 'Box', folded: false, keys: [] }],
    loose: []
  }
  const moved = moveToFolder(layout, ['c'], { folder: null, relativeTo: 'a' }, ids)
  const restored = readFolderLayout(JSON.stringify(deleteBotFolder(moved, 'work')))
  expect(arrangeFolders(entries, restored, true).visible.map((e) => e.id)).toEqual(['c', 'a', 'b'])
  const next = moveToFolder(restored, ['b'], { folder: null, relativeTo: 'a' }, ids)
  expect(arrangeFolders(entries, next, true).visible.map((e) => e.id)).toEqual(['c', 'b', 'a'])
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

it('keeps following host order after a drop that did not change the order', () => {
  const layout = readFolderLayout('{"folders":[{"id":"work","name":"Work","keys":[]}]}')
  const dropped = moveToFolder(layout, ['a'], { folder: null, relativeTo: 'b' }, ['a', 'b'])
  const restored = readFolderLayout(JSON.stringify(deleteBotFolder(dropped, 'work')))
  const { visible } = arrangeFolders([{ id: 'b' }, { id: 'a' }], restored, true)
  expect(visible.map((entry) => entry.id)).toEqual(['b', 'a'])
})

it('keeps mixed folder positions across a partial roster edit and reload', () => {
  const initial = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'work', name: 'Work', keys: ['local/c'] },
        { id: 'home', name: 'Home', keys: [] }
      ]
    })
  )
  const roster = ['local/a', 'peer/b', 'local/c', 'local/d']
  const before = moveToFolder(
    initial,
    ['local/a'],
    { folder: null, relativeTo: 'folder:work' },
    roster
  )
  const mixed = reorderFolder(before, 'folder:home', 'peer/b', true, roster)
  const filed = moveToFolder(mixed, ['local/a'], { folder: 'work' })
  const restored = readFolderLayout(JSON.stringify(filed))
  const { rows } = arrangeFolders(
    roster.map((id) => ({ id })),
    restored,
    true
  )
  expect(rows.map((row) => row.id)).toEqual([
    'folder:work',
    'local/c',
    'local/a',
    'peer/b',
    'folder:home',
    'local/d'
  ])
})

it('keeps a newly arrived bot above a folder when the last saved bot above it is filed', () => {
  const initial = readFolderLayout('{"folders":[{"id":"work","name":"Work","keys":[]}]}')
  const mixed = moveToFolder(initial, ['local/a'], { folder: null, relativeTo: 'folder:work' }, [
    'local/a'
  ])
  const roster = ['local/x', 'local/a']
  const filed = moveToFolder(mixed, ['local/a'], { folder: 'work' }, roster)
  const restored = readFolderLayout(JSON.stringify(filed))
  expect(
    arrangeFolders(
      roster.map((id) => ({ id })),
      restored,
      true
    ).rows.map((row) => row.id)
  ).toEqual(['local/x', 'folder:work', 'local/a'])
})

it('snapshots visible non-Manual order before a positional drop while keeping hidden rows', () => {
  const layout = readFolderLayout(
    JSON.stringify({
      folders: [{ id: 'work', name: 'Work', keys: ['peer/hidden', 'local/a', 'local/b'] }],
      loose: ['local/c', 'local/d']
    })
  )
  const visible = ['local/b', 'local/a', 'local/d', 'local/c']
  const seeded = snapshotVisibleOrder(layout, visible)
  const moved = moveToFolder(
    seeded,
    ['local/c'],
    { folder: null, relativeTo: 'local/d', after: false },
    visible
  )
  expect(moved.folders[0]?.keys).toEqual(['local/b', 'local/a', 'peer/hidden'])
  expect(
    arrangeFolders(
      visible.map((id) => ({ id })),
      moved,
      true
    ).rows.map((row) => row.id)
  ).toEqual(['folder:work', 'local/b', 'local/a', 'local/c', 'local/d'])
})

it('reorders a folder past another folder in non-Manual without switching to Manual', () => {
  const layout = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'work', name: 'Work', keys: ['local/a'] },
        { id: 'home', name: 'Home', keys: ['local/b'] }
      ],
      loose: []
    })
  )
  const savedOrder = ['local/a', 'local/b', 'local/c', 'local/d']
  const visibleOrder = ['local/b', 'local/a', 'local/d', 'local/c']
  const result = applyFolderReorderDrop(layout, 'folder:home', 'folder:work', false, {
    manual: false,
    savedOrder,
    visibleOrder
  })
  expect(result.switchesToManual).toBe(false)
  expect(result.layout.folders.map((f) => f.id)).toEqual(['home', 'work'])
  expect(result.layout.loose).toEqual([])
})

it('snapshots visible order and switches to Manual when dragging a folder among loose bots', () => {
  const layout = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'work', name: 'Work', keys: ['local/a'] },
        { id: 'home', name: 'Home', keys: ['local/b'] }
      ],
      loose: []
    })
  )
  const savedOrder = ['local/a', 'local/b', 'local/c', 'local/d']
  const visibleOrder = ['local/b', 'local/a', 'local/d', 'local/c']
  const result = applyFolderReorderDrop(layout, 'folder:work', 'local/d', true, {
    manual: false,
    savedOrder,
    visibleOrder
  })
  expect(result.switchesToManual).toBe(true)
  expect(
    arrangeFolders(
      visibleOrder.map((id) => ({ id })),
      result.layout,
      true
    ).rows.map((row) => row.id)
  ).toEqual(['folder:home', 'local/b', 'local/d', 'folder:work', 'local/a', 'local/c'])
})

it('keeps pinned loose entries at the top and pinned members first inside folders', () => {
  const layout = readFolderLayout(
    JSON.stringify({
      folders: [{ id: 'work', name: 'Work', keys: ['local/a', 'local/b'] }],
      loose: ['local/c', 'local/d']
    })
  )
  const entries = ['local/a', 'local/b', 'local/c', 'local/d'].map((id) => ({ id }))
  const pinned = new Set(['local/d', 'local/b'])
  const { rows } = arrangeFolders(entries, layout, true, (entry) => pinned.has(entry.id))
  expect(rows.map((row) => row.id)).toEqual([
    'local/d',
    'folder:work',
    'local/b',
    'local/a',
    'local/c'
  ])
})
