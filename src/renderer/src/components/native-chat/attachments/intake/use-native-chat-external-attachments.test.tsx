// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ tabsByWorktree: {}, unifiedTabsByWorktree: {} }) }
}))

import { useNativeChatExternalAttachments } from './use-native-chat-external-attachments'
import type { NativeChatPendingAttachmentChips } from './native-chat-session-attachment-drop'

const chips: NativeChatPendingAttachmentChips = {
  begin: vi.fn(() => 'chip-1'),
  resolve: vi.fn(() => true),
  drop: vi.fn(() => true),
  attachReferences: vi.fn()
} as unknown as NativeChatPendingAttachmentChips

afterEach(() => {
  cleanup()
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
})
