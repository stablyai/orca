// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))
const uploadMocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  upload: vi.fn()
}))
vi.mock('../uploads/native-chat-session-attachment-upload', () => ({
  prepareNativeChatSessionAttachmentUpload: uploadMocks.prepare,
  uploadNativeChatSessionAttachmentPaths: uploadMocks.upload,
  abortNativeChatSessionAttachmentUpload: vi.fn()
}))
const storeState: { current: Record<string, unknown> } = vi.hoisted(() => ({
  current: { tabsByWorktree: {}, unifiedTabsByWorktree: {} }
}))
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => storeState.current }
}))

import {
  hasNativeChatStagedFiles,
  releaseNativeChatStagedFiles
} from '../../drafts/native-chat-draft-attachment-staging'
import { replaceRuntimeEnvironmentRevisions } from '../../../../runtime/rpc/environment-revisions/runtime-environment-revision'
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

  it('stages images locally and eagerly uploads non-image docs for remote bot item comments', async () => {
    const scope = 'bot-item-comment:runtime:env-1:agent:item-1'
    let chipSeq = 0
    const localChips: NativeChatPendingAttachmentChips = {
      begin: vi.fn(() => `chip-${++chipSeq}`),
      resolve: vi.fn(() => true),
      drop: vi.fn(() => true),
      attachReferences: vi.fn(() => true)
    }
    uploadMocks.prepare.mockResolvedValue({
      ok: true,
      target: {
        environmentId: 'env-1',
        sessionId: 'bot-item:1',
        expectedEnvironmentPairingRevision: 1,
        expectedEnvironmentRuntimeId: 'rt-1'
      }
    })
    uploadMocks.upload.mockImplementation(async (paths: string[]) => ({
      uploaded: paths.map((p) => ({ sourcePath: p, path: p.replace('/tmp/', '/remote/') })),
      skipped: [],
      failed: []
    }))
    const prevApi: unknown = Reflect.get(window, 'api')
    Reflect.set(window, 'api', { fs: { stat: vi.fn().mockResolvedValue({ isDirectory: false }) } })
    replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 1, pairingRevision: 1 }])
    try {
      const { result } = renderHook(() =>
        useNativeChatExternalAttachments({
          terminalTabId: 'tab-bot-1',
          draftScopeKey: scope,
          structuredWorktreeId: 'repo-1::/wt',
          structuredSession: { sessionId: 'bot-item:1', runtimeEnvironmentId: 'env-1' },
          disabled: false,
          attachResolvedPaths: (_paths, _conn, options) => options?.operation?.apply?.(vi.fn()),
          pendingChips: localChips,
          setNotice: vi.fn()
        })
      )
      await result.current.captureExternalDrop()(['/tmp/shot.png', '/tmp/spec.md'])
      expect(hasNativeChatStagedFiles(scope)).toBe(true)
      expect(localChips.resolve).toHaveBeenCalledWith(
        'chip-1',
        '/tmp/shot.png',
        undefined,
        expect.any(Object)
      )
      expect(localChips.attachReferences).toHaveBeenCalledWith(
        [{ id: 'chip-2', path: '/remote/spec.md' }],
        undefined
      )
    } finally {
      replaceRuntimeEnvironmentRevisions([])
      releaseNativeChatStagedFiles(scope)
      Reflect.set(window, 'api', prevApi)
      uploadMocks.prepare.mockReset()
      uploadMocks.upload.mockReset()
    }
  })
})
