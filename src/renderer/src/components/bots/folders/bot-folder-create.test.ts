import { expect, it } from 'vitest'
import { placeCreatedBotInFolder } from './bot-folder-create'
import { arrangeFolders, readFolderLayout } from './bot-sidebar-folders'

it('files a newly created bot into a folded folder and unfolds it across a reload', () => {
  const saved = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'work', name: 'Work', icon: 'Box', folded: true, keys: ['local/a'] },
        { id: 'home', name: 'Home', icon: 'Star', folded: true, keys: ['local/b'] }
      ],
      loose: ['local/c', 'folder:work', 'folder:home']
    })
  )
  const placed = placeCreatedBotInFolder(saved, 'work', 'peer/new', [
    'local/a',
    'local/b',
    'local/c',
    'peer/new'
  ])
  const restored = readFolderLayout(JSON.stringify(placed))
  const roster = ['peer/new', 'local/c', 'local/a', 'local/b'].map((id) => ({ id }))
  expect(arrangeFolders(roster, restored, true).rows.map((row) => row.id)).toEqual([
    'local/c',
    'folder:work',
    'local/a',
    'peer/new',
    'folder:home'
  ])
  expect(restored.folders.map((f) => f.folded)).toEqual([false, true])
  expect(arrangeFolders(roster, restored, false).visible.map((row) => row.id)).toEqual([
    'peer/new',
    'local/a',
    'local/c'
  ])
})

it('leaves a newly created bot loose without changes when its folder was deleted', () => {
  const saved = readFolderLayout(
    JSON.stringify({
      folders: [{ id: 'home', name: 'Home', icon: 'Star', folded: true, keys: ['local/b'] }],
      loose: ['local/c', 'folder:home']
    })
  )
  const placed = placeCreatedBotInFolder(saved, 'work', 'local/new', ['local/b', 'local/c'])
  expect(placed).toBe(saved)
  expect(
    arrangeFolders(
      ['local/new', 'local/b', 'local/c'].map((id) => ({ id })),
      placed,
      true
    ).rows.map((row) => row.id)
  ).toEqual(['local/new', 'local/c', 'folder:home'])
})

it('preserves a move made in another window before creation finishes', () => {
  const layout = {
    folders: [
      { id: 'work', name: 'Work', icon: 'Box', folded: true, keys: [] },
      { id: 'home', name: 'Home', icon: 'Star', folded: true, keys: ['peer/new'] }
    ],
    loose: []
  }
  expect(placeCreatedBotInFolder(layout, 'work', 'peer/new', [])).toBe(layout)
})

it('keeps a top-level position saved while creation was pending', () => {
  const layout = {
    folders: [{ id: 'work', name: 'Work', icon: 'Box', folded: true, keys: [] }],
    loose: ['local/a', 'peer/new', 'folder:work']
  }
  expect(placeCreatedBotInFolder(layout, 'work', 'peer/new', [])).toBe(layout)
})
