// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../shared/bots/bot-sidebar-view'
import { BotFolderDialog } from './BotFolderDialog'
import type { FolderAction } from './BotFolderMenu'
import { applyBotFolderAction } from './bot-folder-action'
import {
  folderLayoutHere,
  snapshotPartialOrder,
  withoutFoldersElsewhere
} from './bot-folder-partial-view'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import { saveFolders, toggleBotFolder, unfoldBotFolder } from './bot-folder-storage'
import {
  arrangeFolders,
  indexBotFolders,
  moveToFolder,
  readFolderLayout,
  type BotFolder,
  type FolderLayout
} from './bot-sidebar-folders'
import { applyFolderReorderDrop } from './bot-folder-reorder-drop'
import { saveFolderDrop } from './use-bot-folder-drag'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

// Names starting with h are in this window, those with x are not. `new` ones were never placed.
const EVERY = 'xNew1 hNew xNew2 x1 h1 x2 h2 h3 x3 x4 h4 x5 xLoose1 hLoose1 xLoose2 hLoose2'.split(
  ' '
)
const HERE = EVERY.filter((id) => id.startsWith('h'))
const folder = (id: string, keys: string, folded = false): BotFolder => ({
  id,
  name: id,
  icon: 'Layers',
  color: undefined,
  folded,
  keys: keys.split(' ')
})
const LAYOUT: FolderLayout = {
  folders: [
    folder('team', 'x1 h1 x2 h2 h3'),
    folder('away', 'x3 x4'),
    folder('ops', 'h4 x5', true)
  ],
  loose: ['xLoose1', 'hLoose1', 'folder:ops', 'xLoose2', 'hLoose2']
}
const item = (id: string) => ({ id })
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the folder writers read only ids.
const HERE_ENTRIES = HERE.map(item) as BotSidebarSelectionEntry[]

const stored = (): FolderLayout => readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY))
/** What the main window shows of everything this window does not list, in order and with its folder. */
const unseen = (layout: FolderLayout): string[] => {
  const { rows, byKey } = arrangeFolders(EVERY.map(item), layout, true)
  const open = { ...layout, folders: layout.folders.map((f) => ({ ...f, folded: false })) }
  const ids = arrangeFolders(EVERY.map(item), open, true).rows.map(({ id }) => id)
  expect(rows.length).toBeGreaterThan(0)
  return (
    ids
      .filter((id) => id.startsWith('x') || id === 'folder:away')
      .map((id) => ({ id, parent: byKey.get(id)?.id ?? '-' }))
      // Folders shown here may move, and take their other members along.
      .sort((left, right) => left.parent.localeCompare(right.parent))
      .map(({ id, parent }) => `${parent}/${id}`)
  )
}

const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
beforeEach(() => {
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(LAYOUT))
  vi.stubGlobal('api', {
    ownership: { windowKind: 'bot', windowKey: 'win-2' },
    ui: { set: async () => {} }
  })
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: async (_name: string, run: () => boolean) => run() }
  })
  useAppStore.setState({
    collapsedGroups: new Set(),
    botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'name' }
  })
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  if (originalLocks) {
    Object.defineProperty(navigator, 'locks', originalLocks)
  }
})

const drop = (
  target: Parameters<typeof saveFolderDrop>[0],
  keys: readonly string[],
  manual: boolean,
  shown = HERE,
  layout = LAYOUT
) =>
  saveFolderDrop(
    target,
    {
      layout: folderLayoutHere(layout, HERE_ENTRIES, new Set()),
      order: EVERY,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the folder writers read only ids.
      visibleEntries: shown.map(item) as BotSidebarSelectionEntry[],
      selectedEntries: [],
      clearSelection: () => {}
    },
    keys,
    manual
  )
const reversed = HERE.toReversed()
const submit = (action: FolderAction, button: string) => {
  render(
    <BotFolderDialog
      action={action}
      layout={LAYOUT}
      entries={HERE_ENTRIES}
      order={EVERY}
      onClose={() => {}}
      onSaved={() => {}}
    />
  )
  if (action.kind !== 'add' && action.kind !== 'icon') {
    fireEvent.change(screen.getByRole('textbox', { name: 'Folder name' }), {
      target: { value: 'Renamed' }
    })
  }
  fireEvent.click(screen.getByRole('button', { name: button }))
}

it.each<[string, () => void]>([
  ['a bot into another folder', () => drop({ folder: 'ops' }, ['h1'], false)],
  ['a new bot into a folder', () => drop({ folder: 'team' }, ['hNew'], true)],
  ['two bots out of their folder', () => drop({ folder: null }, ['h1', 'h4'], false)],
  ['a bot within a folder', () => drop({ relativeTo: 'h1', after: false }, ['h3'], true)],
  ['a bot within the list', () => drop({ relativeTo: 'hLoose2', after: true }, ['hNew'], true)],
  [
    'a bot within a folder while sorted another way',
    () => drop({ relativeTo: 'h2', after: false }, ['h1'], false, reversed)
  ],
  [
    'a bot within the list while sorted another way',
    () => drop({ relativeTo: 'hLoose1', after: true }, ['hLoose2'], false, reversed)
  ],
  ['a selection into a new folder', () => submit({ kind: 'new', keys: ['h1'] }, 'Create folder')],
  ['a rename', () => submit({ kind: 'rename', folder: LAYOUT.folders[0]! }, 'Save')]
])('keeps what other windows hold in place after %s', async (_name, act) => {
  act()

  await vi.waitFor(() => expect(stored()).not.toEqual(LAYOUT))
  expect(unseen(stored())).toEqual(unseen(LAYOUT))
})

it.each([
  { target: 'folder:ops', after: true, manual: false },
  { target: 'folder:ops', after: true, manual: true },
  { target: 'hLoose2', after: false, manual: true },
  { target: 'hLoose1', after: true, manual: false }
])('moves a folder past $target, manual: $manual', ({ target, after, manual }) => {
  const { layout } = applyFolderReorderDrop(LAYOUT, 'folder:team', target, after, {
    manual,
    savedOrder: EVERY,
    visibleOrder: ['folder:team', 'folder:ops', ...reversed],
    partial: true
  })
  const without = (rows: string[]) => rows.filter((row) => !row.startsWith('team/'))

  expect(layout.folders.map(({ id }) => id)).not.toEqual(['team', 'away', 'ops'])
  expect(without(unseen(layout))).toEqual(without(unseen(LAYOUT)))
  expect(layout.folders.find(({ id }) => id === 'team')?.keys.filter((k) => k[0] === 'x')).toEqual([
    'x1',
    'x2'
  ])
})

it('folds for this window only, and starts unfolded', () => {
  const before = localStorage.getItem(BOT_FOLDER_KEY)
  const shown = () =>
    folderLayoutHere(stored(), HERE_ENTRIES, useAppStore.getState().collapsedGroups).folders

  expect(shown().map(({ id, folded }) => [id, folded])).toEqual([
    ['team', false],
    ['ops', false]
  ])
  toggleBotFolder(shown()[0]!)
  expect(shown().map(({ folded }) => folded)).toEqual([true, false])
  expect(unfoldBotFolder('h1', () => true)).toBe(true)
  expect(shown().map(({ folded }) => folded)).toEqual([false, false])
  expect(localStorage.getItem(BOT_FOLDER_KEY)).toBe(before)
})

it('keeps newly saved empty subfolders within the secondary window’s visible branch', async () => {
  localStorage.setItem(
    BOT_FOLDER_KEY,
    JSON.stringify({
      folders: [
        folder('team', 'h1 folder:remote'),
        folder('remote', 'x3 folder:remote-child'),
        { ...folder('remote-child', ''), keys: [] },
        { ...folder('other', ''), keys: [] }
      ],
      loose: ['h2', 'xLoose1']
    })
  )
  for (const [id, parentId] of [
    ['empty', 'team'],
    ['child', 'empty']
  ] as const) {
    await expect(
      saveFolders((layout) =>
        applyBotFolderAction(layout, {
          action: { kind: 'new', keys: [], parentId },
          id,
          name: id,
          appearance: { icon: 'Box' },
          chosen: [],
          order: EVERY,
          unfoldsHere: true
        })
      )
    ).resolves.toBe(true)
  }

  const here = [item('h1'), item('h2')]
  const visible = folderLayoutHere(stored(), here, new Set())
  expect(arrangeFolders(here, visible, true).rows.map(({ id }) => id)).toEqual([
    'folder:team',
    'h1',
    'folder:empty',
    'folder:child',
    'h2'
  ])
  expect(indexBotFolders(visible.folders).byKey.get('folder:child')?.id).toBe('empty')
})

it('keeps nested ancestors and unlisted sibling slots when a secondary window seeds Manual', async () => {
  const layout: FolderLayout = {
    folders: [
      folder('team', 'folder:backend folder:away', true),
      folder('backend', 'h1 x2 folder:api h3', true),
      folder('api', 'h2'),
      folder('away', 'x3')
    ],
    loose: []
  }
  const here = ['h3', 'h2', 'h1'].map(item)
  const shown = folderLayoutHere(layout, here, new Set())
  expect(shown.folders.map(({ id }) => id)).toEqual(['team', 'backend', 'api'])
  expect(shown.folders[0]?.keys).toEqual(['folder:backend'])
  const seeded = snapshotPartialOrder(
    layout,
    ['folder:team', 'folder:backend', 'folder:api', ...here.map(({ id }) => id)],
    [...here.map(({ id }) => id), 'x2', 'x3']
  )
  expect(indexBotFolders(seeded.folders).byId.get('backend')?.keys).toEqual([
    'folder:api',
    'x2',
    'h3',
    'h1'
  ])
  expect(indexBotFolders(seeded.folders).byKey.get('folder:away')?.id).toBe('team')

  expect(await saveFolders(() => seeded)).toBe(true)
  const saved = localStorage.getItem(BOT_FOLDER_KEY)
  for (const visible of shown.folders.slice(0, 2)) {
    toggleBotFolder(visible)
  }
  expect(
    folderLayoutHere(stored(), here, useAppStore.getState().collapsedGroups).folders.map(
      ({ folded }) => folded
    )
  ).toEqual([true, true, false])
  expect(unfoldBotFolder('h2', () => true)).toBe(true)
  expect(useAppStore.getState().collapsedGroups.size).toBe(0)
  expect(localStorage.getItem(BOT_FOLDER_KEY)).toBe(saved)
})

it('lists folder places only for the folders here', () => {
  const layout = moveToFolder(LAYOUT, ['folder:away'], {
    folder: null,
    relativeTo: 'xLoose1',
    after: true
  })
  const here = folderLayoutHere(layout, HERE_ENTRIES, new Set())

  expect(arrangeFolders(HERE.map(item), here, true).rows.map(({ id }) => id)).toEqual(
    'folder:team h1 h2 h3 hNew hLoose1 folder:ops h4 hLoose2'.split(' ')
  )
})

it('keeps bots that are not loaded in order when a folder moves past the ones here', () => {
  const layout = { folders: [folder('team', 'h1')], loose: [] }
  const { layout: moved } = applyFolderReorderDrop(layout, 'folder:team', 'h2', true, {
    manual: true,
    savedOrder: ['h1', 'h2'],
    visibleOrder: ['folder:team', 'h1', 'h2'],
    partial: true
  })

  const main = arrangeFolders(['x1', 'x2', 'x3', 'h2', 'h1'].map(item), moved, true)
  expect(main.rows.map(({ id }) => id)).toEqual(['x1', 'x2', 'x3', 'h2', 'folder:team', 'h1'])
})

it('keeps the folders here where they are shown when a drop switches to Manual', async () => {
  const layout = {
    folders: [folder('team', 'h1'), folder('ops', 'h4')],
    loose: ['h2', 'folder:ops', 'h3', 'x3']
  }
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
  drop({ relativeTo: 'h2', after: false }, ['h3'], false, ['h1', 'h4', 'h2', 'h3'], layout)

  await vi.waitFor(() => expect(stored()).not.toEqual(layout))
  const here = arrangeFolders(['h1', 'h4', 'h2', 'h3'].map(item), stored(), true)
  expect(here.rows.map(({ id }) => id)).toEqual('folder:team h1 folder:ops h4 h3 h2'.split(' '))
})

it.each([
  { moved: 'h2', anchor: 'h1', after: false, edited: false },
  { moved: 'folder:backend', anchor: 'h3', after: true, edited: false },
  { moved: 'h2', anchor: 'h1', after: false, edited: true }
])(
  'guards an undo of $moved across a nested save and read, concurrent edit: $edited',
  async ({ moved, anchor, after, edited }) => {
    const layout: FolderLayout = {
      folders: [
        folder('team', 'folder:backend h3'),
        folder('api', 'h1 h2'),
        folder('backend', 'folder:api')
      ],
      loose: []
    }
    const rows = () => arrangeFolders(HERE.map(item), stored(), true).rows.map(({ id }) => id)
    localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
    const before = rows()
    const notification = vi.spyOn(toast, 'info')
    drop({ relativeTo: anchor, after }, [moved], false, ['h1', 'h2', 'h3'], layout)
    await vi.waitFor(() => expect(useAppStore.getState().botSidebarView.sortBy).toBe('manual'))
    expect(rows()).not.toEqual(before)
    expect(stored().folders.map(({ id }) => id)).toEqual(['team', 'backend', 'api'])

    if (edited) {
      await saveFolders((current) => moveToFolder(current, ['h3'], { folder: 'api' }))
    }
    const afterEdit = rows()
    const action = notification.mock.lastCall?.[1]?.action
    if (!action || typeof action !== 'object' || !('onClick' in action)) {
      throw new Error('The drop did not offer to restore the previous order')
    }
    const button = render(<button onClick={action.onClick}>Restore order</button>)
    fireEvent.click(button.getByRole('button', { name: 'Restore order' }))
    await vi.waitFor(() => expect(useAppStore.getState().botSidebarView.sortBy).toBe('name'))
    expect(rows()).toEqual(edited ? afterEdit : before)
  }
)

it('leaves out only the folders whose every member is in another window, and keeps their place', () => {
  const layout: FolderLayout = {
    folders: [folder('partly', 'x1 h1'), folder('away', 'x3 gone x4', true), folder('last', 'h4')],
    loose: ['h2', 'folder:partly', 'folder:away', 'h3', 'folder:empty', 'folder:last']
  }
  layout.folders.splice(2, 0, { ...folder('empty', ''), keys: [] })
  const every = 'x1 h1 h2 h3 x3 x4 h4'.split(' ').map(item)
  const here = every.filter(({ id }) => id.startsWith('h'))
  const ids = (from: FolderLayout, entries = here) =>
    arrangeFolders(entries, from, true).rows.map(({ id }) => id)
  const hide = (from: FolderLayout, away: string) =>
    withoutFoldersElsewhere(from, every, new Set(away.split(' ')))

  expect(ids(hide(layout, 'x1 x3 x4'))).toEqual(
    'h2 folder:partly h1 h3 folder:empty folder:last h4'.split(' ')
  )
  // One came home; the other is hidden for another reason.
  expect(hide(layout, 'x1 x3')).toEqual(layout)

  // Moves made around the hidden folder: a row to where it was, and a folder past it.
  const dropped = moveToFolder(
    layout,
    ['h2'],
    { folder: null, relativeTo: 'folder:partly', after: true },
    every.map(({ id }) => id)
  )
  const { layout: moved } = applyFolderReorderDrop(dropped, 'folder:last', 'h2', false, {
    manual: true,
    savedOrder: every.map(({ id }) => id),
    visibleOrder: here.map(({ id }) => id)
  })
  expect(ids(hide(moved, 'x1 x3 x4'))).toEqual(
    'folder:partly h1 folder:last h4 h2 h3 folder:empty'.split(' ')
  )
  expect(ids(moved, every)).toEqual(
    'folder:partly x1 h1 folder:last h4 h2 folder:away h3 folder:empty'.split(' ')
  )
  expect(moved.folders.find(({ id }) => id === 'away')).toEqual(layout.folders[1])
})
