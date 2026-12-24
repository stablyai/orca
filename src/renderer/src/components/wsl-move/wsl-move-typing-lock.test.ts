// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { registerPendingEditorFlush } from '@/components/editor/save/flush/editor-pending-flush'
import { useAppStore } from '@/store'
import { followWslMoveTypingLock } from './wsl-move-typing-lock'

const initial = useAppStore.getState()
afterEach(async () => {
  await followWslMoveTypingLock({ phase: 'unlock' }, () => {})
  useAppStore.setState(initial, true)
  vi.unstubAllGlobals()
})

function typeInto(input: HTMLElement): boolean {
  return input.dispatchEvent(new Event('beforeinput', { bubbles: true, cancelable: true }))
}

it('stops input until unlocked, and saves text an editor had not handed over yet', async () => {
  const set = async () => ({ status: 'applied' })
  vi.stubGlobal('api', { session: { set, flush: async () => {} } })
  const fileId = '/w/a.md'
  useAppStore.setState({
    workspaceSessionReady: true,
    hydrationSucceeded: true,
    openFiles: [
      {
        id: fileId,
        filePath: fileId,
        relativePath: 'a.md',
        worktreeId: 'repo-1::/w',
        language: 'markdown',
        isDirty: false,
        mode: 'edit'
      }
    ]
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

it('reports a save main did not store as failed', async () => {
  const set = async () => ({ status: 'skipped' })
  vi.stubGlobal('api', { session: { set, flush: async () => {} } })
  useAppStore.setState({ workspaceSessionReady: true, hydrationSucceeded: true })
  const respond = vi.fn()
  await followWslMoveTypingLock({ phase: 'lock', requestId: 'r1', reason: 'move' }, respond)
  expect(respond).toHaveBeenCalledWith({ requestId: 'r1', saved: false, unsavedFiles: [] })
})
