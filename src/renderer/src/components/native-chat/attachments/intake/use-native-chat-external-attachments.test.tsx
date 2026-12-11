// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))
const storeState: { current: Record<string, unknown> } = vi.hoisted(() => ({
  current: { tabsByWorktree: {}, unifiedTabsByWorktree: {} }
}))
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => storeState.current }
}))

import { useNativeChatExternalAttachments } from './use-native-chat-external-attachments'
import type { NativeChatPendingAttachmentChips } from './native-chat-session-attachment-drop'

const chips = {
  begin: vi.fn(() => 'chip-1'),
  resolve: vi.fn(() => true),
  drop: vi.fn(() => true),
  attachReferences: vi.fn(() => true)
} satisfies NativeChatPendingAttachmentChips

afterEach(() => {
  cleanup()
  storeState.current = { tabsByWorktree: {}, unifiedTabsByWorktree: {} }
  toastError.mockClear()
})

describe('useNativeChatExternalAttachments', () => {
  it('reports a drop whose composer closed while its files were prepared', async () => {
    const attachResolvedPaths = vi.fn()
    const { result, unmount } = renderHook(() =>
      useNativeChatExternalAttachments({
        terminalTabId: 'pending-worktree-creation:creation-1:tab',
        draftScopeKey: 'pending-worktree-creation:creation-1',
        structuredWorktreeId: 'repo-1::/source',
        structuredSession: {
          sessionId: 'pending-worktree-creation:creation-1',
          attachmentStagingScope: 'pending-worktree-creation:creation-1',
          runtimeEnvironmentId: null
        },
        disabled: false,
        attachResolvedPaths,
        pendingChips: chips,
        setNotice: vi.fn()
      })
    )
    // Captured at drop time; the pane then goes away (its worktree finished) before preparation returns.
    const deliver = result.current.captureExternalDrop()
    unmount()

    await deliver(['/Users/me/Desktop/shot.png'])

    expect(toastError).toHaveBeenCalledWith("Couldn't attach shot.png.")
    expect(attachResolvedPaths).not.toHaveBeenCalled()
    expect(chips.begin).not.toHaveBeenCalled()
  })

  it('takes images into a local chat whose new worktree is not listed yet', () => {
    const ownerFor = (executionHostId: string) => {
      // Only the chat's tab is known: the worktree list has not caught up with the new worktree.
      storeState.current = {
        tabsByWorktree: {},
        unifiedTabsByWorktree: {
          'repo-1::/new': [
            {
              id: 'tab-1',
              contentType: 'agent-session',
              entityId: 'session-1',
              worktreeId: 'repo-1::/new',
              executionHostId
            }
          ]
        }
      }
      const { result } = renderHook(() =>
        useNativeChatExternalAttachments({
          terminalTabId: 'tab-1',
          draftScopeKey: 'agent-session:session-1',
          structuredWorktreeId: 'repo-1::/new',
          structuredSession: { sessionId: 'session-1', runtimeEnvironmentId: null },
          disabled: false,
          attachResolvedPaths: vi.fn(),
          pendingChips: chips,
          setNotice: vi.fn()
        })
      )
      return result.current.resolveAttachmentOwner()
    }

    expect(ownerFor('local')).toEqual({ kind: 'local', structuredSessionId: 'session-1' })
    // A chat on another host still waits: its agent could not read a file saved here.
    expect(ownerFor('ssh:box')).toEqual({ kind: 'not-ready' })
  })
})
