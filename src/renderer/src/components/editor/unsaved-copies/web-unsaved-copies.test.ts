// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { UnsavedCopy } from './web-unsaved-copy-storage'

// What every page of one browser shares, across the module resets that stand for a reload.
const browser = vi.hoisted(() => {
  const state: Record<string, unknown> = {}
  return {
    stored: new Map<string, UnsavedCopy>(),
    refuses: false,
    livePages: new Set<string>(),
    pages: 0,
    pageId: '',
    pending: Array<{ text: string; isBehind: boolean }>(),
    /** Views that hold something other than \`pending\`. */
    pendingByView: new Map<string, { text: string; isBehind: boolean }[]>(),
    subscriber: (): void => {},
    state
  }
})

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => browser.state } }))
vi.mock('@/store/use-app-store-keys', () => ({
  subscribeAppStoreKeys: (_keys: unknown, listener: () => void) => {
    browser.subscriber = listener
  }
}))
vi.mock('@/web/runtime/client/web-active-environment-ref', () => ({
  getActiveWebEnvironmentOrNull: () => ({ id: 'env' })
}))
vi.mock('@/runtime/workspace-layout/server/held-draft-entries', () => ({
  unsavedTextOfTab: (
    { editorDrafts }: { editorDrafts: Record<string, string> },
    file: { id: string; isDirty: boolean; mode: string }
  ) => (file.isDirty && file.mode === 'edit' ? editorDrafts[file.id] : undefined)
}))
vi.mock('@/store/slices/editor/buffers/editor-pending-flush', () => ({
  flushEditorViewsForSave: async () => true,
  pendingEditorTexts: (viewId: string) => browser.pendingByView.get(viewId) ?? browser.pending,
  subscribePendingEditorInput: () => () => {}
}))
vi.mock('../save/queue/editor-save-disk-precondition', () => ({
  editorModelSiblingTabs: (_state: unknown, file: unknown) => [file]
}))
vi.mock('./web-unsaved-copy-notice', () => ({
  noteTextsStored: vi.fn(),
  showKeptTextsNotice: vi.fn(),
  showNotRestoredNotice: vi.fn(),
  showNotStoredNotice: vi.fn()
}))
vi.mock('./web-unsaved-copy-pages', () => ({
  get unsavedCopyPageId() {
    return browser.pageId
  },
  announceCopiesChanged: () => {},
  joinUnsavedCopyPages: () => {},
  openUnsavedCopyPages: async () => new Set(browser.livePages)
}))
vi.mock('./web-unsaved-copy-storage', () => ({
  readStoredCopies: async () => [...browser.stored.values()],
  changeStoredCopies: async (change: {
    written?: UnsavedCopy[]
    removedIds?: string[]
    consumed?: UnsavedCopy[]
  }) => {
    if (browser.refuses) {
      throw new Error('storage is full')
    }
    change.written?.forEach((copy) => browser.stored.set(copy.id, copy))
    change.removedIds?.forEach((id) => browser.stored.delete(id))
    change.consumed?.forEach(({ id }) => browser.stored.delete(id))
  }
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the copies read only these fields of a tab.
const file = {
  id: 'file',
  worktreeId: 'repo::/w',
  filePath: '/w/notes.md',
  relativePath: 'notes.md',
  language: 'markdown',
  mode: 'edit',
  isDirty: false
} as OpenFile

function setState(change: Record<string, unknown>): void {
  browser.state = { ...browser.state, ...change }
  browser.subscriber()
}

const type = (text: string): void =>
  setState({ openFiles: [{ ...file, isDirty: true }], editorDrafts: { file: text } })

/** A new page of the same browser with the file open and clean; the page before it is gone. */
async function openPage() {
  vi.resetModules()
  browser.pageId = `page-${++browser.pages}`
  browser.livePages = new Set([browser.pageId])
  browser.state = {
    openFiles: [file],
    editorDrafts: {},
    strandedEditorDrafts: {},
    settleRecoveredStrandedEditorDrafts: () => {
      browser.state = { ...browser.state, strandedEditorDrafts: {} }
    },
    setLastKnownDiskSignature: () => {},
    setExternalMutation: () => {},
    markFileDirty: () => {},
    setEditorDraft: (_id: string, text: string) => type(text)
  }
  const page = await import('./web-unsaved-copies')
  page.keepUnsavedTextsInBrowser()
  await vi.advanceTimersByTimeAsync(0)
  return page
}

const settle = () => vi.advanceTimersByTimeAsync(5_000)
const storedTexts = () => [...browser.stored.values()].map((copy) => copy.content)

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  browser.stored.clear()
  browser.refuses = false
  browser.pending = []
  browser.pendingByView.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('offers text typed before a reload, and restores it once', async () => {
  await openPage()
  type('draft')
  await settle()

  const page = await openPage()
  const offer = page.offeredUnsavedCopy(file)
  expect(offer?.content).toBe('draft')
  await page.restoreUnsavedCopy(file, offer!, false)
  await settle()
  expect(browser.state.editorDrafts).toEqual({ file: 'draft' })
  expect(page.offeredUnsavedCopy(file)).toBeNull()
  // The restored text is unsaved again, so this page keeps its own copy of it.
  expect(storedTexts()).toEqual(['draft'])
})

it('writes at once when the page goes away', async () => {
  await openPage()
  type('last words')
  window.dispatchEvent(new Event('pagehide'))
  await vi.advanceTimersByTimeAsync(0)
  expect(storedTexts()).toEqual(['last words'])
})

it('keeps the text of a file another window closed', async () => {
  const page = await openPage()
  type('draft')
  await settle()
  setState({
    openFiles: [],
    editorDrafts: {},
    strandedEditorDrafts: { [file.worktreeId]: [{ ...file, dirtyDraftContent: 'draft' }] }
  })
  await settle()
  expect(page.offeredUnsavedCopy(file)?.content).toBe('draft')
})

it('forgets the text once the file is saved', async () => {
  const page = await openPage()
  type('draft')
  await settle()
  setState({ openFiles: [file], editorDrafts: {} })
  await settle()
  expect(storedTexts()).toEqual([])
  expect(page.offeredUnsavedCopy(file)).toBeNull()
})

it('does not offer text another open page is still typing', async () => {
  await openPage()
  const typing = browser.pageId
  type('draft')
  await settle()
  const page = await openPage()
  expect(page.offeredUnsavedCopy(file)?.content).toBe('draft')
  browser.livePages.add(typing)
  document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  expect(page.offeredUnsavedCopy(file)).toBeNull()
})

it('keeps text typed meanwhile when an older one is restored', async () => {
  await openPage()
  type('old')
  await settle()
  const page = await openPage()
  const offer = page.offeredUnsavedCopy(file)!
  type('typed meanwhile')
  await page.restoreUnsavedCopy(file, offer, false)
  await settle()
  expect(browser.state.editorDrafts).toEqual({ file: 'old' })
  expect(page.offeredUnsavedCopy(file)?.content).toBe('typed meanwhile')
})

it('does not offer a discarded text again when the browser refuses to remove it', async () => {
  await openPage()
  type('draft')
  await settle()
  const page = await openPage()
  browser.refuses = true
  page.discardUnsavedCopy(page.offeredUnsavedCopy(file)!)
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(0)
  expect(page.offeredUnsavedCopy(file)).toBeNull()
  expect(storedTexts()).toEqual(['draft'])
  browser.refuses = false
  document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  expect(storedTexts()).toEqual([])
})

it('keeps text edited in an unstaged diff', async () => {
  await openPage()
  setState({
    openFiles: [{ ...file, id: 'file', mode: 'diff', diffSource: 'unstaged', isDirty: true }],
    editorDrafts: { file: 'from the diff' }
  })
  await settle()
  expect(storedTexts()).toEqual(['from the diff'])
})

it('keeps every pane typing, beside the draft a cell has fallen behind', async () => {
  await openPage()
  browser.pending = [
    { text: 'old file with my cell', isBehind: true },
    { text: 'other pane', isBehind: false }
  ]
  type('newer draft')
  await settle()
  expect(storedTexts()).toEqual(['other pane', 'old file with my cell'])
  browser.pending = []
  type('newer draft')
  await settle()
  expect(storedTexts()).toEqual(['newer draft'])
})

it('does not restamp a text from behind the file with a newer disk version', async () => {
  await openPage()
  const dirtyOn = (lastKnownDiskSignature: string) =>
    setState({
      openFiles: [{ ...file, isDirty: true, lastKnownDiskSignature }],
      editorDrafts: { file: 'newer draft' }
    })
  browser.pending = [{ text: 'old file with my cell', isBehind: true }]
  dirtyOn('first')
  await settle()
  dirtyOn('second')
  await settle()
  const behind = [...browser.stored.values()].find((copy) => copy.isBehind)
  expect(behind).toMatchObject({ content: 'old file with my cell', diskSignature: 'first' })
})

it('keeps a cell text that the draft set aside on close does not hold', async () => {
  await openPage()
  browser.pending = [{ text: 'old file with my cell', isBehind: true }]
  type('newer draft')
  await settle()
  browser.pending = []
  setState({
    openFiles: [],
    editorDrafts: {},
    strandedEditorDrafts: { [file.worktreeId]: [{ ...file, dirtyDraftContent: 'newer draft' }] }
  })
  await settle()
  expect(storedTexts().sort()).toEqual(['newer draft', 'old file with my cell'])
})

it('takes what a cell was typed since the last write when its tab closes', async () => {
  await openPage()
  browser.pending = [{ text: 'cell', isBehind: true }]
  type('newer draft')
  await settle()
  browser.pending = [{ text: 'cell typed on', isBehind: true }]
  setState({ openFiles: [], editorDrafts: {} })
  await settle()
  expect(storedTexts()).toContain('cell typed on')
})

it('keeps the last keys of one file when another closes with the same text', async () => {
  await openPage()
  const other = { ...file, id: 'other', filePath: '/w/other.md', isDirty: true }
  browser.pendingByView.set('other', [])
  browser.pending = [{ text: 'cell', isBehind: false }]
  setState({
    openFiles: [{ ...file, isDirty: true }, other],
    editorDrafts: { other: 'cell typed on' }
  })
  await settle()
  browser.pending = [{ text: 'cell typed on', isBehind: false }]
  setState({ openFiles: [], editorDrafts: {} })
  await settle()
  const kept = [...browser.stored.values()].filter((copy) => copy.content === 'cell typed on')
  expect(kept.map((copy) => copy.filePath).sort()).toEqual([file.filePath, other.filePath].sort())
})
