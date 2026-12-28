import { expect, it } from 'vitest'
import { applyBotFolderAction } from './bot-folder-action'
import { arrangeFolders, moveToFolder, readFolderLayout } from './bot-sidebar-folders'

it('checks sibling names against the current parent when creating or renaming a subfolder', () => {
  const layout = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'dev', name: 'Development', keys: ['folder:first'] },
        { id: 'first', name: 'Checkout', keys: [] },
        { id: 'prod', name: 'Production', keys: ['folder:draft'] },
        { id: 'draft', name: 'Draft', keys: [] }
      ]
    })
  )
  const edit = {
    name: 'Checkout',
    appearance: { icon: 'Layers' },
    chosen: [],
    order: [],
    unfoldsHere: false
  }
  const create = {
    ...edit,
    action: { kind: 'new', keys: [], parentId: 'prod' } as const,
    id: 'second'
  }
  const created = applyBotFolderAction(layout, create)
  expect(created.folders.find((f) => f.id === 'prod')?.keys).toEqual([
    'folder:draft',
    'folder:second'
  ])
  const second = created.folders.find((f) => f.id === 'second')!
  const recased = applyBotFolderAction(created, {
    ...edit,
    id: second.id,
    action: { kind: 'rename', folder: second },
    name: 'CHECKOUT'
  })
  expect(recased.folders.find((f) => f.id === second.id)?.name).toBe('CHECKOUT')
  expect(
    applyBotFolderAction(created, { ...create, id: 'third', name: ' ＣＨＥＣＫＯＵＴ ' })
  ).toBe(created)
  expect(applyBotFolderAction(layout, { ...create, action: { kind: 'new', keys: [] } })).toBe(
    layout
  )

  const draft = layout.folders.find((f) => f.id === 'draft')!
  const rename = { ...edit, id: draft.id, action: { kind: 'rename', folder: draft } as const }
  const renamed = applyBotFolderAction(layout, rename)
  expect(renamed.folders.find((f) => f.id === draft.id)?.name).toBe('Checkout')
  const moved = moveToFolder(layout, ['folder:draft'], { folder: 'dev' })
  expect(moved).not.toBe(layout)
  expect(applyBotFolderAction(moved, rename)).toBe(moved)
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
