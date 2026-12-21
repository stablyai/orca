// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../shared/bots/bot-sidebar-view'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import { arrangeFolders, readFolderLayout, type FolderLayout } from './bot-sidebar-folders'
import { dropInBotFolders, type FolderDrag } from './use-bot-folder-drag'

type ToastOptions = { action?: { label: string; onClick: () => void } }

const toastMocks = vi.hoisted(() => ({
  info: vi.fn<(_title: string, _options?: ToastOptions) => void>(),
  dismiss: vi.fn(),
  error: vi.fn()
}))

vi.mock('sonner', () => ({ toast: toastMocks }))

function makeEntry(id: string): FolderDrag['savedEntries'][number] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dropInBotFolders reads only `id` from entries.
  return { id } as FolderDrag['savedEntries'][number]
}

const originalApi = Object.getOwnPropertyDescriptor(window, 'api')

beforeEach(() => {
  localStorage.clear()
  toastMocks.info.mockReset()
  toastMocks.dismiss.mockReset()
  toastMocks.error.mockReset()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ui: { set: vi.fn().mockResolvedValue(undefined) } }
  })
  useAppStore.setState({ botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'name' } })
  // Use navigator.locks stub so saveFolders runs synchronously via a microtask in happy-dom.
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: (_name: string, cb: () => boolean) => Promise.resolve(cb()) }
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  if (originalApi) {
    Object.defineProperty(window, 'api', originalApi)
  } else {
    Reflect.deleteProperty(window, 'api')
  }
})

it('restores both sortBy and the pre-drop folder order on Undo after dragging a folder below loose bots', async () => {
  const initial: FolderLayout = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'work', name: 'Work', icon: 'Box', folded: false, keys: ['local/a'] },
        { id: 'home', name: 'Home', icon: 'Star', folded: false, keys: ['local/b'] }
      ],
      loose: []
    })
  )
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(initial))

  const list = document.createElement('div')
  const workEl = document.createElement('div')
  workEl.dataset.botFolder = 'work'
  const homeEl = document.createElement('div')
  homeEl.dataset.botFolder = 'home'
  const cEl = document.createElement('div')
  cEl.dataset.botSidebarEntry = 'local/c'
  const dEl = document.createElement('div')
  dEl.dataset.botSidebarEntry = 'local/d'
  dEl.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 100, width: 200, height: 40 })
  list.append(workEl, homeEl, cEl, dEl)
  document.body.append(list)

  vi.spyOn(document, 'elementFromPoint').mockReturnValue(dEl)

  const visibleEntries = ['local/a', 'local/b', 'local/c', 'local/d'].map(makeEntry)
  dropInBotFolders(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: targetAt reads only clientX/clientY from the drop event.
    { clientX: 50, clientY: 135 } as PointerEvent,
    'folder:work',
    list,
    {
      layout: initial,
      savedEntries: visibleEntries,
      visibleEntries,
      selectedEntries: [],
      clearSelection: () => {}
    },
    ['folder:work'],
    true,
    false
  )

  await vi.waitFor(() => {
    expect(useAppStore.getState().botSidebarView.sortBy).toBe('manual')
    expect(toastMocks.info).toHaveBeenCalledTimes(1)
  })

  const afterDrop = readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY))
  expect(afterDrop.folders.map((folder) => folder.id)).toEqual(['home', 'work'])
  expect(arrangeFolders(visibleEntries, afterDrop, true).rows.map((row) => row.id)).toEqual([
    'folder:home',
    'local/b',
    'local/c',
    'local/d',
    'folder:work',
    'local/a'
  ])

  const toastOptions = toastMocks.info.mock.calls[0]?.[1]
  expect(toastOptions?.action?.label).toBe('Back to Name')
  toastOptions?.action?.onClick()

  await vi.waitFor(() => {
    expect(useAppStore.getState().botSidebarView.sortBy).toBe('name')
    expect(readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY)).folders.map((f) => f.id)).toEqual(
      ['work', 'home']
    )
  })

  const restored = readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY))
  expect(restored.loose).toEqual([])
  expect(arrangeFolders(visibleEntries, restored, false).rows.map((row) => row.id)).toEqual([
    'folder:work',
    'local/a',
    'folder:home',
    'local/b',
    'local/c',
    'local/d'
  ])
})
