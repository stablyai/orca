import { expect, it } from 'vitest'
import {
  arrangeFolders,
  deleteBotFolder,
  moveToFolder,
  readFolderLayout,
  reorderFolder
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

it('lists pinned rows above every folder and files them again once unpinned', () => {
  const layout = readFolderLayout(
    JSON.stringify({
      folders: [{ id: 'work', name: 'Work', folded: true, keys: ['filed', 'filed-pinned'] }],
      loose: []
    })
  )
  const roster = [{ id: 'filed-pinned' }, { id: 'loose-pinned' }, { id: 'filed' }, { id: 'loose' }]
  const arranged = arrangeFolders(roster, layout, false, (entry) => entry.id.endsWith('pinned'))
  // A folded folder hides its members, never a pinned one.
  expect(arranged.rows.map((row) => row.id)).toEqual([
    'filed-pinned',
    'loose-pinned',
    'folder:work',
    'loose'
  ])
  expect(arranged.byKey.has('filed-pinned')).toBe(false)
  expect(arrangeFolders(roster, layout, false).rows.map((row) => row.id)).toEqual([
    'folder:work',
    'loose-pinned',
    'loose'
  ])
})
