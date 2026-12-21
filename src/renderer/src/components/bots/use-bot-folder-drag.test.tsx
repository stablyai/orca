// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../shared/bots/bot-sidebar-view'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import { arrangeFolders, readFolderLayout, type FolderLayout } from './bot-sidebar-folders'
import {
  applyBotDragLiftToRows,
  BOT_DROP_GAP_ROW_ID,
  computeInitialBotDropGap,
  dropInBotFolders,
  type FolderDrag
} from './use-bot-folder-drag'

type ToastOptions = {
  action?: { label: string; onClick: (event?: { preventDefault?: () => void }) => void }
}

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

it('preserves active sort when dropping a loose bot onto an expanded folder member or a member onto a loose bot', async () => {
  useAppStore.setState({ botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'recent' } })
  const initial: FolderLayout = readFolderLayout(
    JSON.stringify({
      folders: [{ id: 'work', name: 'Work', icon: 'Box', folded: false, keys: ['local/a'] }],
      loose: []
    })
  )
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(initial))

  const list = document.createElement('div')
  const aEl = document.createElement('div')
  aEl.dataset.botParentFolder = 'work'
  aEl.dataset.botSidebarEntry = 'local/a'
  aEl.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 40, width: 200, height: 40 })
  const cEl = document.createElement('div')
  cEl.dataset.botSidebarEntry = 'local/c'
  cEl.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 100, width: 200, height: 40 })
  list.append(aEl, cEl)
  document.body.append(list)

  const visibleEntries = ['local/a', 'local/c'].map(makeEntry)
  const drag = {
    layout: initial,
    savedEntries: visibleEntries,
    visibleEntries,
    selectedEntries: [],
    clearSelection: () => {}
  }

  vi.spyOn(document, 'elementFromPoint').mockReturnValue(aEl)
  dropInBotFolders(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: targetAt reads only clientX/clientY from the drop event.
    { clientX: 50, clientY: 75 } as PointerEvent,
    'local/c',
    list,
    drag,
    ['local/c'],
    true,
    false
  )

  await vi.waitFor(() => {
    expect(readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY)).folders[0]?.keys).toEqual([
      'local/a',
      'local/c'
    ])
  })
  expect(useAppStore.getState().botSidebarView.sortBy).toBe('recent')
  expect(toastMocks.info).not.toHaveBeenCalled()

  // Dragging a folder member onto a loose bot removes it from the folder without leaving Recent.
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(initial))
  vi.spyOn(document, 'elementFromPoint').mockReturnValue(cEl)
  dropInBotFolders(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: targetAt reads only clientX/clientY from the drop event.
    { clientX: 50, clientY: 135 } as PointerEvent,
    'local/a',
    list,
    drag,
    ['local/a'],
    true,
    false
  )

  await vi.waitFor(() => {
    expect(readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY)).folders[0]?.keys).toEqual([])
  })
  expect(readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY)).loose).toEqual([])
  expect(useAppStore.getState().botSidebarView.sortBy).toBe('recent')
  expect(toastMocks.info).not.toHaveBeenCalled()
})

it('keeps Undo active when folder restore fails and skips switching sort if sort changed while saving', async () => {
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
  const cEl = document.createElement('div')
  cEl.dataset.botSidebarEntry = 'local/c'
  cEl.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 100, width: 200, height: 40 })
  list.append(workEl, cEl)
  document.body.append(list)
  vi.spyOn(document, 'elementFromPoint').mockReturnValue(cEl)

  const visibleEntries = ['local/a', 'local/b', 'local/c'].map(makeEntry)
  const drag = {
    layout: initial,
    savedEntries: visibleEntries,
    visibleEntries,
    selectedEntries: [],
    clearSelection: () => {}
  }

  // Simulate sort changing while saveFolders lock is pending.
  let releaseLock: () => void = () => {}
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (_name: string, cb: () => boolean) =>
        new Promise<boolean>((resolve) => {
          releaseLock = () => resolve(cb())
        })
    }
  })

  dropInBotFolders(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: targetAt reads only clientX/clientY from the drop event.
    { clientX: 50, clientY: 135 } as PointerEvent,
    'folder:work',
    list,
    drag,
    ['folder:work'],
    true,
    false
  )
  useAppStore.setState({ botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'recent' } })
  releaseLock()
  await Promise.resolve()
  await Promise.resolve()
  expect(useAppStore.getState().botSidebarView.sortBy).toBe('recent')
  expect(toastMocks.info).not.toHaveBeenCalled()

  // Now test Undo restore failure keeping sort at Manual and toast open for retry, including repeated clicks while restoring.
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(initial))
  useAppStore.setState({ botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'name' } })
  const pendingRestoreRejects: ((error: Error) => void)[] = []
  let holdNextSave = false
  let restoreLockCalls = 0
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (_name: string, cb: () => boolean) => {
        if (holdNextSave) {
          holdNextSave = false
          restoreLockCalls += 1
          return new Promise<boolean>((_resolve, reject) => {
            pendingRestoreRejects.push(reject)
          })
        }
        return Promise.resolve(cb())
      }
    }
  })
  dropInBotFolders(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: targetAt reads only clientX/clientY from the drop event.
    { clientX: 50, clientY: 135 } as PointerEvent,
    'folder:work',
    list,
    drag,
    ['folder:work'],
    true,
    false
  )
  await vi.waitFor(() => expect(toastMocks.info).toHaveBeenCalledTimes(1))

  const firstPreventDefault = vi.fn()
  const repeatPreventDefault = vi.fn()
  holdNextSave = true
  const onClick = toastMocks.info.mock.calls[0]?.[1]?.action?.onClick
  onClick?.({ preventDefault: firstPreventDefault })
  // A second click while restoring still prevents toast dismissal without starting a duplicate save.
  onClick?.({ preventDefault: repeatPreventDefault })
  expect(firstPreventDefault).toHaveBeenCalledTimes(1)
  expect(repeatPreventDefault).toHaveBeenCalledTimes(1)
  expect(restoreLockCalls).toBe(1)

  pendingRestoreRejects[0]?.(new Error('quota exceeded'))
  await vi.waitFor(() => expect(toastMocks.error).toHaveBeenCalledTimes(1))
  expect(useAppStore.getState().botSidebarView.sortBy).toBe('manual')

  // Retry succeeds and restores both layout and previous sort.
  onClick?.({ preventDefault: firstPreventDefault })
  await vi.waitFor(() => expect(useAppStore.getState().botSidebarView.sortBy).toBe('name'))
  expect(readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY)).folders.map((f) => f.id)).toEqual([
    'work',
    'home'
  ])
})

it('lifts selected rows across folders and loose entries into one drop gap and lands them together on drop into the gap', async () => {
  useAppStore.setState({ botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy: 'manual' } })
  const initial: FolderLayout = readFolderLayout(
    JSON.stringify({
      folders: [
        { id: 'ops', name: 'Ops', icon: 'Layers', folded: false, keys: ['local/a', 'local/b'] }
      ],
      loose: ['local/c', 'local/d', 'local/e', 'local/f']
    })
  )
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(initial))

  const visibleEntries = ['local/a', 'local/b', 'local/c', 'local/d', 'local/e', 'local/f'].map(
    makeEntry
  )
  const arranged = arrangeFolders(visibleEntries, initial, true)
  const lifted = new Set(['local/a', 'local/c', 'local/e'])

  // Initial gap when grabbing local/c sits before local/d after local/a, local/c, local/e all lift out.
  const initialGap = computeInitialBotDropGap(arranged.rows, 'local/c', lifted, arranged.byKey)
  expect(initialGap).toEqual({ folder: null, relativeTo: 'local/d', after: false })

  const displayRows = applyBotDragLiftToRows(arranged.rows, lifted, initialGap, arranged.byKey, 52)
  expect(displayRows.map((row) => row.id)).toEqual([
    'folder:ops',
    'local/b',
    BOT_DROP_GAP_ROW_ID,
    'local/d',
    'local/f'
  ])

  // Background update removes the gap anchor mid-drag: list closes up safely without throwing.
  const afterBgDelete = arranged.rows.filter((row) => row.id !== 'local/d')
  expect(
    applyBotDragLiftToRows(afterBgDelete, lifted, initialGap, arranged.byKey, 52).map(
      (row) => row.id
    )
  ).toEqual(['folder:ops', 'local/b', 'local/f'])

  // Dropping directly onto the rendered gap element after local/f lands all 3 together in order.
  const list = document.createElement('div')
  const gapEl = document.createElement('div')
  gapEl.dataset.botDropGap = ''
  gapEl.dataset.botDropGapFolder = ''
  gapEl.dataset.botDropGapRelativeTo = 'local/f'
  gapEl.dataset.botDropGapAfter = 'true'
  list.append(gapEl)
  document.body.append(list)
  vi.spyOn(document, 'elementFromPoint').mockReturnValue(gapEl)

  const clearSelection = vi.fn()
  dropInBotFolders(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: targetAt reads only clientX/clientY from the drop event.
    { clientX: 50, clientY: 200 } as PointerEvent,
    'local/c',
    list,
    {
      layout: initial,
      savedEntries: visibleEntries,
      visibleEntries,
      selectedEntries: ['local/a', 'local/c', 'local/e'].map(makeEntry),
      clearSelection
    },
    ['local/a', 'local/c', 'local/e'],
    true,
    true
  )

  await vi.waitFor(() => {
    expect(clearSelection).toHaveBeenCalledTimes(1)
  })
  const after = readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY))
  expect(after.folders[0]?.keys).toEqual(['local/b'])
  expect(arrangeFolders(visibleEntries, after, true).rows.map((row) => row.id)).toEqual([
    'folder:ops',
    'local/b',
    'local/d',
    'local/f',
    'local/a',
    'local/c',
    'local/e'
  ])
})
