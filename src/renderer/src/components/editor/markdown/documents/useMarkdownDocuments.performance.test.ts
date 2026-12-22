// @vitest-environment happy-dom
// Guards issue #49061: saving a Markdown document already in the list, and the watch event its write
// raises, start no worktree listing (each one spawns ripgrep on main).
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import type { FsChangeEvent } from '../../../../../../shared/file-watch/filesystem-change-event'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { ORCA_WORKTREE_FILE_CHANGE_EVENT } from '@/runtime/files/watching/worktree-file-change-event'
import { getLatestMarkdownMembershipChangeAt } from './use-markdown-document-watch-refresh'
import { useMarkdownDocuments } from './useMarkdownDocuments'

const ROOT = '/repo'
const listed: MarkdownDocument[] = [
  { filePath: '/repo/README.md', relativePath: 'README.md', basename: 'README.md', name: 'README' },
  { filePath: '/repo/docs/a.md', relativePath: 'docs/a.md', basename: 'a.md', name: 'a' }
]
let listings = 0

vi.mock('@/store/index', () => {
  const state: Record<string, never> = {}
  const useAppStore = Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
    getState: () => state
  })
  return { useAppStore }
})
vi.mock('./markdown-document-worktree-path-selector', () => ({
  selectMarkdownDocumentWorktreePath: () => ROOT
}))
vi.mock('@/lib/workspace/ownership/connection-owner-resolution', () => ({
  getConnectionIdFromState: () => null
}))
vi.mock('@/lib/files/access/file-owner-runtime-target', () => ({
  getRuntimeTargetForFileOwner: () => ({ kind: 'local' })
}))
vi.mock('../../file-ownership/restored-editor-workspace-runtime-owner', () => ({
  findRestoredEditorWorkspaceRuntimeOwner: () => null
}))
vi.mock('@/runtime/files/metadata/runtime-file-metadata-client', () => ({
  listRuntimeMarkdownDocuments: async () => {
    listings += 1
    return listed
  },
  statRuntimePath: async () => ({ size: 0, isDirectory: false, mtime: 0 })
}))

function openMarkdown(filePath: string): OpenFile {
  return {
    id: filePath,
    filePath,
    relativePath: filePath.slice(ROOT.length + 1),
    worktreeId: 'wt',
    language: 'markdown',
    isDirty: false,
    mode: 'edit'
  }
}

async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000)
  })
}

async function mount(filePath: string) {
  const hook = renderHook(() =>
    useMarkdownDocuments(openMarkdown(filePath), true, 'source', async () => true)
  )
  await settle()
  expect(listings).toBe(1)
  return hook
}

function dispatchWatchEvent(...events: FsChangeEvent[]): void {
  act(() => {
    window.dispatchEvent(
      new CustomEvent(ORCA_WORKTREE_FILE_CHANGE_EVENT, {
        detail: { runtimeEnvironmentId: null, payload: { worktreePath: ROOT, events } }
      })
    )
  })
}

async function watchEvent(...events: FsChangeEvent[]): Promise<void> {
  dispatchWatchEvent(...events)
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers()
  listings = 0
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('lists nothing when a listed document is saved and its write arrives as a create', async () => {
  const { result } = await mount('/repo/docs/a.md')

  await act(async () => {
    await result.current.mdSave('# a')
  })
  await watchEvent(
    { kind: 'delete', absolutePath: '/repo/docs/.orca-save-1' },
    { kind: 'create', absolutePath: '/repo/docs/a.md' }
  )

  expect(listings).toBe(1)
})

it('records a listed path recreated before the armed listing starts', async () => {
  await mount('/repo/docs/a.md')

  dispatchWatchEvent({ kind: 'delete', absolutePath: '/repo/docs/a.md' })
  const deletedAt = getLatestMarkdownMembershipChangeAt(null, ROOT)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50)
  })
  // A listing joined after the delete could predate the recreate unless freshAfter moves past it.
  dispatchWatchEvent({ kind: 'create', absolutePath: '/repo/docs/a.md' })

  expect(getLatestMarkdownMembershipChangeAt(null, ROOT)).toBeGreaterThan(deletedAt ?? Infinity)
  await settle()
  expect(listings).toBe(2)
})

// PR #76743: paused-watch polls must not repeatedly traverse the workspace for link suggestions.
it('reuses the listing during watcher downtime and reconciles on recovery', async () => {
  await mount('/repo/docs/a.md')
  async function resync(down: boolean): Promise<void> {
    act(() => {
      window.dispatchEvent(
        new CustomEvent(ORCA_WORKTREE_FILE_CHANGE_EVENT, {
          detail: {
            runtimeEnvironmentId: null,
            payload: {
              worktreePath: ROOT,
              events: [{ kind: 'overflow', absolutePath: ROOT }],
              resync: true,
              watchStillDown: down
            }
          }
        })
      )
    })
    await settle()
  }
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000)
    })
    await resync(true)
  }
  expect(listings).toBe(1)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(240000)
  })
  await resync(true)
  expect(listings).toBe(2)
  await resync(false)
  expect(listings).toBe(3)
})

// PR #76743: local file changes must update link candidates without relisting the workspace.
it('keeps link candidates current across local changes without relisting the tree', async () => {
  const { result } = await mount('/repo/docs/a.md')
  const paths = () => result.current.markdownDocuments.map((d) => d.relativePath)
  await watchEvent({ kind: 'create', absolutePath: '/repo/b.MDX', isDirectory: false })
  expect(paths()).toContain('b.MDX')
  await watchEvent({
    kind: 'rename',
    oldAbsolutePath: '/repo/b.MDX',
    absolutePath: '/repo/c.markdown',
    isDirectory: false
  })
  expect(paths()).not.toContain('b.MDX')
  expect(paths()).toContain('c.markdown')
  await watchEvent(
    { kind: 'delete', absolutePath: '/repo/c.markdown' },
    { kind: 'delete', absolutePath: '/repo/docs' }
  )
  expect(paths()).toEqual(['README.md'])
  await watchEvent({ kind: 'update', absolutePath: '/repo/README.md' })
  expect(listings).toBe(1)
})

// PR #76743: hidden panes must skip scans on clean reveals and listed saves, refreshing only on missed changes.
it('does not scan hidden panes and refreshes only after missed changes', async () => {
  const pane = renderHook(
    (visible: boolean) =>
      useMarkdownDocuments(
        openMarkdown('/repo/docs/a.md'),
        true,
        'source',
        async () => true,
        visible
      ),
    { initialProps: true }
  )
  await settle()
  pane.rerender(false)
  await act(async () => {
    await pane.result.current.mdSave('save listed doc while hidden')
  })
  pane.rerender(true)
  await settle()
  expect(listings).toBe(1)
  pane.rerender(false)
  await watchEvent({ kind: 'create', absolutePath: '/repo/new.md', isDirectory: false })
  expect(listings).toBe(1)
  pane.rerender(true)
  await settle()
  expect(listings).toBe(2)
})

// PR #76743: saving an unlisted document while hidden must still refresh link candidates on reveal.
it('refreshes on reveal after saving an unlisted document while hidden', async () => {
  const pane = renderHook(
    (visible: boolean) =>
      useMarkdownDocuments(
        openMarkdown('/repo/unlisted.md'),
        true,
        'source',
        async () => true,
        visible
      ),
    { initialProps: true }
  )
  await settle()
  expect(listings).toBe(1)
  pane.rerender(false)
  await act(async () => {
    await pane.result.current.mdSave('save unlisted doc while hidden')
  })
  expect(listings).toBe(1)
  pane.rerender(true)
  await settle()
  expect(listings).toBe(2)
})
