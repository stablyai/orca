import { expect, it } from 'vitest'
import {
  arrangeFolders,
  deleteBotDivider,
  dividerKey,
  insertBotDivider,
  moveToFolder,
  readFolderLayout,
  renameBotDivider,
  snapshotVisibleOrder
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

it('persists, reorders, labels, and hides dividers outside manual sort while keeping offline hosts intact', () => {
  const initial = readFolderLayout(null)
  const order = ['local/a', 'peer/offline', 'local/b', 'local/c']
  const inserted = insertBotDivider(
    initial,
    { id: 'd1', relativeTo: 'local/a', after: true },
    order
  )
  const labeled = renameBotDivider(inserted, 'd1', '  Engineering  ')
  const restored = readFolderLayout(JSON.stringify(labeled))

  const onlineRoster = ['local/a', 'local/b', 'local/c'].map((id) => ({ id }))
  const manual = arrangeFolders(onlineRoster, restored, true)
  expect(manual.rows.map((row) => row.id)).toEqual([
    'local/a',
    dividerKey('d1'),
    'local/b',
    'local/c'
  ])
  expect(manual.visible.map((row) => row.id)).toEqual(['local/a', 'local/b', 'local/c'])
  expect(restored.dividers).toEqual([{ id: 'd1', label: 'Engineering' }])

  // Dividers hide in non-Manual sort modes without modifying stored layout.
  const smart = arrangeFolders(onlineRoster, restored, false)
  expect(smart.rows.map((row) => row.id)).toEqual(['local/a', 'local/b', 'local/c'])

  // Moving the divider preserves the disconnected remote host entry in its slot.
  const reordered = moveToFolder(restored, [dividerKey('d1')], {
    folder: null,
    relativeTo: 'local/b',
    after: true
  })
  const fullRoster = order.map((id) => ({ id }))
  expect(arrangeFolders(fullRoster, reordered, true).rows.map((row) => row.id)).toEqual([
    'local/a',
    'peer/offline',
    'local/b',
    dividerKey('d1'),
    'local/c'
  ])

  // Clearing the label removes it; deleting the divider removes both metadata and slot.
  const unlabeled = renameBotDivider(reordered, 'd1', '   ')
  expect(unlabeled.dividers).toEqual([{ id: 'd1' }])
  const deleted = deleteBotDivider(unlabeled, 'd1')
  expect(deleted.dividers).toBeUndefined()
  expect(deleted.loose).not.toContain(dividerKey('d1'))
})

it('rejects dividers filed inside folders and prunes orphan divider keys from older clients', () => {
  const layout = readFolderLayout(
    JSON.stringify({
      folders: [
        {
          id: 'work',
          name: 'Work',
          icon: 'Box',
          folded: false,
          keys: [dividerKey('d1'), 'local/a']
        }
      ],
      loose: [dividerKey('orphan'), 'local/b', dividerKey('d1')],
      dividers: [
        { id: 'd1', label: 'Ops' },
        { id: 'unplaced', label: 'Ghost' }
      ]
    })
  )
  expect(layout.folders[0]?.keys).toEqual(['local/a'])
  expect(layout.loose).toEqual(['local/b', dividerKey('d1')])
  expect(layout.dividers).toEqual([{ id: 'd1', label: 'Ops' }])

  // Explicit move into a folder must never file a divider inside the folder.
  const attempted = moveToFolder(layout, [dividerKey('d1')], { folder: 'work' })
  expect(attempted).toBe(layout)
})

it('preserves existing divider positions when snapshotting visible order outside manual sort', () => {
  const simple = readFolderLayout(
    JSON.stringify({
      folders: [],
      loose: ['local/a', dividerKey('x'), 'local/b', 'local/c'],
      dividers: [{ id: 'x' }]
    })
  )
  const simpleWithY = insertBotDivider(
    snapshotVisibleOrder(simple, ['local/a', 'local/b', 'local/c']),
    { id: 'y', relativeTo: 'local/b', after: true },
    ['local/a', 'local/b', 'local/c']
  )
  expect(simpleWithY.loose).toEqual([
    'local/a',
    dividerKey('x'),
    'local/b',
    dividerKey('y'),
    'local/c'
  ])

  const layout = readFolderLayout(
    JSON.stringify({
      folders: [{ id: 'work', name: 'Work', icon: 'Box', folded: true, keys: ['local/f'] }],
      loose: [
        dividerKey('top'),
        'folder:work',
        dividerKey('after-folder'),
        'local/a',
        dividerKey('x'),
        dividerKey('x2'),
        'local/b',
        'peer/offline',
        dividerKey('after-offline'),
        'local/c'
      ],
      dividers: [
        { id: 'top' },
        { id: 'after-folder' },
        { id: 'x', label: 'Group' },
        { id: 'x2' },
        { id: 'after-offline' }
      ]
    })
  )
  const snapshotted = snapshotVisibleOrder(layout, ['local/f', 'local/a', 'local/b', 'local/c'])
  const withNew = insertBotDivider(snapshotted, { id: 'y', relativeTo: 'local/a', after: true }, [
    'local/a',
    'local/b',
    'local/c'
  ])
  expect(withNew.loose).toEqual([
    dividerKey('top'),
    'folder:work',
    dividerKey('after-folder'),
    'local/a',
    dividerKey('y'),
    dividerKey('x'),
    dividerKey('x2'),
    'local/b',
    'local/c',
    'peer/offline',
    dividerKey('after-offline')
  ])
})
