import { expect, it } from 'vitest'
import { getDefaultUIState } from '../../../../../shared/orca-profiles/constants'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import type { BotSidebarFolders } from '../../../../../shared/bots/bot-sidebar-folders'
import { commitRebasedFolderLayout, isFolderOnlyUiWrite } from './web-ui-folder-write'

const open: BotSidebarFolders = {
  folders: [
    { id: 'home', name: 'Home', collapsed: false },
    { id: 'work', name: 'Work', collapsed: false }
  ],
  membership: { 'local/review': 'work' }
}
const moved: BotSidebarFolders = {
  folders: open.folders,
  membership: { 'local/review': 'home' }
}
const deleted: BotSidebarFolders = {
  folders: [{ id: 'home', name: 'Home', collapsed: false }],
  membership: {}
}

function withFolders(folders: BotSidebarFolders): PersistedUIState {
  return { ...getDefaultUIState(), botSidebarFolders: folders }
}

it('treats a folder layout write as local even when it carries the base it edited', () => {
  expect(isFolderOnlyUiWrite({ botSidebarFolders: open, botSidebarFoldersBase: open })).toBe(true)
  expect(isFolderOnlyUiWrite({ botSidebarFolders: open, uiZoomLevel: 1 })).toBe(false)
})

it('rebases again when another tab writes between the read and the write', async () => {
  let stored = withFolders(open)
  let reads = 0
  const read = (): PersistedUIState => {
    reads += 1
    if (reads === 2) {
      stored = withFolders(moved)
    }
    return stored
  }
  const saved = await commitRebasedFolderLayout({
    read,
    write: (state) => {
      stored = state
    },
    updates: { botSidebarFolders: deleted, botSidebarFoldersBase: open }
  })
  expect(saved.botSidebarFolders).toEqual({
    folders: [{ id: 'home', name: 'Home', collapsed: false }],
    membership: { 'local/review': 'home' }
  })
})

it('keeps a preference that changes while the folder layout is rebasing', async () => {
  let folders = open
  let sidebarWidth = 200
  let reads = 0
  let written: PersistedUIState | undefined
  const read = (): PersistedUIState => {
    reads += 1
    if (reads === 2) {
      sidebarWidth = 320
    }
    return { ...getDefaultUIState(), botSidebarFolders: folders, sidebarWidth }
  }
  await commitRebasedFolderLayout({
    read,
    write: (state) => {
      written = state
      folders = state.botSidebarFolders ?? folders
    },
    updates: { botSidebarFolders: moved, botSidebarFoldersBase: open }
  })
  expect(written?.sidebarWidth).toBe(320)
  expect(written?.botSidebarFolders?.membership).toEqual({ 'local/review': 'home' })
})

it('does not write until the shared lock is released', async () => {
  let stored = withFolders(open)
  let release = (): void => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const pending = commitRebasedFolderLayout({
    read: () => stored,
    write: (state) => {
      stored = state
    },
    lock: async (run) => {
      await held
      return run()
    },
    updates: { botSidebarFolders: moved, botSidebarFoldersBase: open }
  })
  await Promise.resolve()
  expect(stored.botSidebarFolders).toEqual(open)
  release()
  await pending
  expect(stored.botSidebarFolders).toEqual(moved)
})

it('keeps both tabs’ edits when their writes share one lock', async () => {
  let stored = withFolders(open)
  let chain = Promise.resolve()
  const lock = <T>(run: () => Promise<T>): Promise<T> => {
    const next = chain.then(run, run)
    chain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }
  const read = () => stored
  const write = (state: PersistedUIState) => {
    stored = state
  }
  const collapsed: BotSidebarFolders = {
    folders: [
      { id: 'home', name: 'Home', collapsed: false },
      { id: 'work', name: 'Work', collapsed: true }
    ],
    membership: { 'local/review': 'work' }
  }
  await Promise.all([
    commitRebasedFolderLayout({
      read,
      write,
      lock,
      updates: { botSidebarFolders: moved, botSidebarFoldersBase: open }
    }),
    commitRebasedFolderLayout({
      read,
      write,
      lock,
      updates: { botSidebarFolders: collapsed, botSidebarFoldersBase: open }
    })
  ])
  expect(stored.botSidebarFolders?.membership).toEqual({ 'local/review': 'home' })
  expect(stored.botSidebarFolders?.folders.find((folder) => folder.id === 'work')?.collapsed).toBe(
    true
  )
})
