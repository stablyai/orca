// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { useNativeChatAttachmentPreviewActions } from './use-native-chat-attachment-preview-actions'

const initialState = useAppStore.getState()
const WORKTREE_ID = 'repo-1::/repo'

beforeEach(() => {
  useAppStore.setState({
    repos: [{ id: 'repo-1', path: '/repo', displayName: 'repo', badgeColor: '#000', addedAt: 0 }],
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: WORKTREE_ID, repoId: 'repo-1', path: '/repo' })]
    }
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
})

const localContext = {
  worktreeId: WORKTREE_ID,
  worktreePath: '/repo',
  target: { kind: 'local' as const }
}

function actionsFor(path: string, canEditInApp: boolean) {
  return renderHook(() =>
    useNativeChatAttachmentPreviewActions({
      path,
      canEditInApp,
      target: { kind: 'local' },
      runtimeContext: localContext,
      onOpened: () => {}
    })
  ).result
}

it('offers Open with default app for a document that has no in-app preview', () => {
  const result = actionsFor('/repo/report.docx', false)

  expect(result.current.hasMenu).toBe(true)
  const actions = result.current.getActions()
  expect(actions.map((action) => action.id)).toEqual(['default-app'])
  expect(actions[0]?.label).toBe('Open with default app')
})

it('keeps the editor action alongside Open with default app for a previewable file', () => {
  const result = actionsFor('/repo/notes.pdf', true)

  const actions = result.current.getActions()
  expect(actions.map((action) => action.id)).toEqual(['default-app', 'editor'])
  expect(actions[0]?.label).toBe('Open with default app')
})
