import { expect, it } from 'vitest'
import { botFolderMirrorOf } from '#shared/bots/folders/bot-folder-mirror'
import { createBotFolderMirror } from '#shared/bots/folders/bot-folder-create-mirror'
import { applyBotFolderAction } from './bot-folder-action'
import { arrangeFolders, moveToFolder, readFolderLayout } from './bot-sidebar-folders'

it('files a new folder with the desktop member keys, moving a bot instead of copying it', () => {
  const saved = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'work', name: 'Work', icon: 'Box', folded: false, keys: ['local/a', 'peer/b'] }
      ],
      loose: ['local/c']
    })
  )
  const applied = applyBotFolderAction(saved, {
    action: { kind: 'new', keys: [] },
    id: 'fresh',
    name: 'Today',
    appearance: { icon: 'Layers' },
    chosen: ['local/a', 'local/c'],
    order: ['local/a', 'peer/b', 'local/c'],
    unfoldsHere: false
  })
  const created = createBotFolderMirror(botFolderMirrorOf(saved), {
    id: 'fresh',
    name: 'Today',
    keys: ['local/a', 'local/c']
  })
  expect(created.ok).toBe(true)
  if (!created.ok) {
    return
  }
  expect(created.mirror).toEqual(botFolderMirrorOf(applied))
  expect(created.mirror.folders.map((folder) => folder.keys)).toEqual([
    ['local/a', 'local/c'],
    ['peer/b']
  ])
})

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
