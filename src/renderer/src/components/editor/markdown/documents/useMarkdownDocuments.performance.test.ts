// @vitest-environment happy-dom
// Guards issue #49061: saving a Markdown document already in the list, and the watch event its write
// raises, start no worktree listing (each one spawns ripgrep on main).
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import type { FsChangeEvent } from '../../../../../../shared/file-watch/filesystem-change-event'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { ORCA_WORKTREE_FILE_CHANGE_EVENT } from '@/runtime/files/watching/worktree-file-change-event'
import { getMarkdownDocumentIndex, resolveMarkdownDocLink } from './markdown-doc-links'
import { getLatestMarkdownMembershipChangeAt } from './use-markdown-document-watch-refresh'
import { useMarkdownDocuments } from './useMarkdownDocuments'

const ROOT = '/repo'
const listed: MarkdownDocument[] = [
  { filePath: '/repo/README.md', relativePath: 'README.md', basename: 'README.md', name: 'README' },
  { filePath: '/repo/docs/a.md', relativePath: 'docs/a.md', basename: 'a.md', name: 'a' }
]
let listings = 0
let listFiles = async (): Promise<MarkdownDocument[]> => [...listed]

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
    return listFiles()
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
  listFiles = async () => [...listed]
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
            ...(down ? { watchStillDown: true as const } : {})
          }
        }
      })
    )
  })
  await settle()
}

// PR #76743: paused-watch polls must not walk the workspace for a list nothing on screen draws on.
it('walks for paused-watch polls only while a link uses the list', async () => {
  const { result } = await mount('/repo/docs/a.md')
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000)
    })
    await resync(true)
  }
  expect(listings).toBe(1)

  const showLink = (): void => {
    resolveMarkdownDocLink('a', getMarkdownDocumentIndex(result.current.markdownDocuments))
  }
  showLink()
  await settle()
  expect(listings).toBe(2)

  showLink()
  await resync(true)
  expect(listings).toBe(3)
  await resync(true)
  expect(listings).toBe(3)
  await resync(false)
  expect(listings).toBe(4)
})

it('stops retrying a failed paused-watch walk once nothing draws on the list', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { result } = await mount('/repo/docs/a.md')
  listFiles = async () => {
    throw new Error('listing failed')
  }
  await resync(true)
  resolveMarkdownDocLink('a', getMarkdownDocumentIndex(result.current.markdownDocuments))
  await settle()
  expect(listings).toBe(2)

  resolveMarkdownDocLink('a', getMarkdownDocumentIndex(result.current.markdownDocuments))
  await resync(true)
  expect(listings).toBe(3)
  await resync(true)
  await resync(true)
  expect(listings).toBe(3)
})

it('starts no second walk for a poll that arrives during a slow unused one', async () => {
  let finish: (documents: MarkdownDocument[]) => void = () => {}
  listFiles = () => new Promise((resolve) => (finish = resolve))
  const { result } = await mount('/repo/docs/a.md')
  await resync(true)
  await resync(true)
  finish([...listed])
  await settle()
  expect(listings).toBe(1)
  expect(result.current.markdownDocuments).toHaveLength(2)

  // That walk began before the polls, so its list is already overdue.
  listFiles = async () => [...listed]
  resolveMarkdownDocLink('a', getMarkdownDocumentIndex(result.current.markdownDocuments))
  await settle()
  expect(listings).toBe(2)
})
