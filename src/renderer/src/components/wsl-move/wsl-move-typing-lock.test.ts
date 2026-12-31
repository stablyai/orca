// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import {
  claimCombinedDiffView,
  clearCombinedDiffViewMemory,
  releaseCombinedDiffView,
  rememberCombinedDiffView
} from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import { registerPendingEditorFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { registerPureClientOverlayFlush } from '@/runtime/workspace-layout/server/pure-client-overlay-flush'
import { setPureClientPartitionFrozen } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { useAppStore } from '@/store'
import { followWslMoveTypingLock } from './wsl-move-typing-lock'

const initial = useAppStore.getState()
afterEach(async () => {
  await followWslMoveTypingLock({ phase: 'unlock' }, () => {})
  useAppStore.setState(initial, true)
  clearCombinedDiffViewMemory()
  vi.unstubAllGlobals()
})

const fileId = '/w/a.md'
const openFile = {
  id: fileId,
  filePath: fileId,
  relativePath: 'a.md',
  worktreeId: 'repo-1::/w',
  language: 'markdown',
  isDirty: false,
  mode: 'edit' as const
}

function typeInto(input: HTMLElement): boolean {
  return input.dispatchEvent(new Event('beforeinput', { bubbles: true, cancelable: true }))
}

it('stops input until unlocked, and saves text an editor had not handed over yet', async () => {
  const set = async () => ({ status: 'applied' })
  vi.stubGlobal('api', { session: { set, flush: async () => {} } })
  useAppStore.setState({
    workspaceSessionReady: true,
    hydrationSucceeded: true,
    openFiles: [openFile]
  })
  const release = registerPendingEditorFlush(fileId, () => {
    useAppStore.getState().setEditorDraft(fileId, 'last words')
    useAppStore.getState().markFileDirty(fileId, true)
  })
  const input = document.body.appendChild(document.createElement('textarea'))
  const respond = vi.fn()

  await followWslMoveTypingLock({ phase: 'lock', requestId: 'r1', reason: 'move' }, respond)
  release()

  expect(respond).toHaveBeenCalledWith({
    requestId: 'r1',
    saved: true,
    unsavedFiles: [expect.objectContaining({ path: 'a.md', inSession: true })]
  })
  expect(typeInto(input)).toBe(false)
  await followWslMoveTypingLock({ phase: 'unlock' }, respond)
  expect(typeInto(input)).toBe(true)
})

it('waits for text of a WSL project only while main may not have it on disk', async () => {
  const set = async (_state: unknown, hostId?: string) => ({
    status: hostId?.startsWith('runtime:') ? 'skipped' : 'applied'
  })
  vi.stubGlobal('api', { session: { set, flush: async () => {} } })
  const repo = { path: '/r', displayName: 'r', badgeColor: '', addedAt: 0 }
  const executionHostId = 'runtime:wsl%3Aubuntu' as const
  const other = { ...openFile, runtimeEnvironmentId: 'wsl:ubuntu', isDirty: true }
  // Opened before its project moved, which now lists only on the host.
  const moved = { ...openFile, id: 'moved', worktreeId: 'repo-2::/w', isDirty: true }
  useAppStore.setState({
    workspaceSessionReady: true,
    hydrationSucceeded: true,
    repos: ['repo-1', 'repo-2'].map((id) => ({ ...repo, id, executionHostId })),
    openFiles: [other, moved],
    editorDrafts: { [other.id]: 'typed there', moved: 'typed here' }
  })
  setPureClientPartitionFrozen('wsl:ubuntu', true)
  let arrives = true
  const stop = registerPureClientOverlayFlush(async () => arrives)
  const lock = async () => {
    const respond = vi.fn()
    await followWslMoveTypingLock(
      { phase: 'lock', requestId: 'r1', reason: 'late-rewrite' },
      respond
    )
    return respond.mock.calls[0][0].unsavedFiles
  }
  const own = expect.objectContaining({ inSession: true, text: 'typed here' })
  expect(await lock()).toEqual([expect.objectContaining({ inSession: true, onHost: true }), own])
  arrives = false
  expect(await lock()).toEqual([expect.objectContaining({ inSession: false }), own])
  stop()
  setPureClientPartitionFrozen('wsl:ubuntu', false)
})

it('reports a save main did not store as failed', async () => {
  const set = async () => ({ status: 'skipped' })
  vi.stubGlobal('api', { session: { set, flush: async () => {} } })
  useAppStore.setState({ workspaceSessionReady: true, hydrationSucceeded: true })
  const respond = vi.fn()
  await followWslMoveTypingLock({ phase: 'lock', requestId: 'r1', reason: 'move' }, respond)
  expect(respond).toHaveBeenCalledWith({ requestId: 'r1', saved: false, unsavedFiles: [] })
})

it.each(['lock', 'check'] as const)(
  'names unsaved files on %s when the window saves nothing, as after a failed session load',
  async (phase) => {
    useAppStore.setState({
      workspaceSessionReady: true,
      hydrationSucceeded: false,
      openFiles: [{ ...openFile, isDirty: true }],
      editorDrafts: { [fileId]: 'typed' }
    })
    const respond = vi.fn()
    await followWslMoveTypingLock({ phase, requestId: 'r1', reason: 'move' }, respond)
    expect(respond).toHaveBeenCalledWith(
      expect.objectContaining({
        unsavedFiles: [expect.objectContaining({ path: 'a.md', inSession: false })]
      })
    )
  }
)

it.each(['give-back', 'late-rewrite'] as const)(
  'does not call text saved for %s when the window saves nothing',
  async (reason) => {
    useAppStore.setState({ workspaceSessionReady: true, hydrationSucceeded: false })
    const respond = vi.fn()
    await followWslMoveTypingLock({ phase: 'lock', requestId: 'r1', reason }, respond)
    expect(respond).toHaveBeenCalledWith({ requestId: 'r1', saved: false, unsavedFiles: [] })
  }
)

it.each([
  { phase: 'check', reason: 'move' },
  { phase: 'lock', reason: 'move' },
  { phase: 'lock', reason: 'give-back' },
  { phase: 'lock', reason: 'late-rewrite' },
  { phase: 'check', reason: 'late-rewrite' }
] as const)('names an edit only an unmounted combined diff holds: %o', async (request) => {
  const set = async () => ({ status: 'applied' })
  vi.stubGlobal('api', { session: { set, flush: async () => {} } })
  useAppStore.setState({ workspaceSessionReady: true, hydrationSucceeded: true })
  const lease = claimCombinedDiffView('changes', openFile.worktreeId)
  rememberCombinedDiffView(lease, {
    view: {
      entrySignature: '',
      gitStatusSignature: '',
      sectionHeights: {},
      loadedIndices: [0],
      sections: [
        {
          key: 'unstaged:a.md',
          area: 'unstaged',
          path: 'a.md',
          status: 'modified',
          originalContent: 'disk',
          modifiedContent: 'unsaved',
          dirty: true,
          collapsed: false,
          loading: false,
          diffResult: null,
          largeDiffRenderLimit: null
        }
      ]
    }
  })
  releaseCombinedDiffView(lease)
  const respond = vi.fn()
  await followWslMoveTypingLock({ ...request, requestId: 'r1' }, respond)
  expect(respond).toHaveBeenCalledWith({
    requestId: 'r1',
    saved: true,
    unsavedFiles: [expect.objectContaining({ path: 'a.md', inSession: false })]
  })
})
