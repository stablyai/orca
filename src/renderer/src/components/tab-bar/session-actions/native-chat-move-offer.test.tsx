// @vitest-environment happy-dom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useNativeChatMoveOffer } from './native-chat-move-offer'

const revision = vi.hoisted((): { current: number | undefined; published: Set<() => void> } => ({
  current: 7,
  published: new Set()
}))

vi.mock('@/store/index', () => ({
  useAppStore: (select: (state: unknown) => unknown) =>
    select({
      unifiedTabsByWorktree: { 'repo-1::/a': [{ id: 'tab-1', executionHostId: 'runtime:env-1' }] }
    })
}))
vi.mock('@/lib/agent-session/resume/history/ai-vault-resume-target', () => ({
  getAiVaultResumeWorkspaceExecutionHostId: () => undefined
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: async () => true
}))
vi.mock('@/runtime/rpc/environment-revisions/runtime-environment-revision', () => ({
  getRuntimeEnvironmentRevision: () => revision.current,
  onRuntimeEnvironmentRevisionsPublished: (listener: () => void) => {
    revision.published.add(listener)
    return () => revision.published.delete(listener)
  }
}))

afterEach(() => {
  cleanup()
  revision.current = 7
  revision.published.clear()
})

describe('useNativeChatMoveOffer', () => {
  it("pins the move to the pairing of the chat's host when the menu asked", async () => {
    const { result, rerender } = renderHook(
      ({ open }: { open: boolean }) =>
        useNativeChatMoveOffer(
          'repo-1::/a',
          'tab-1',
          { sessionId: 'chat-1', agent: 'claude' },
          open
        ),
      { initialProps: { open: true } }
    )
    await waitFor(() => expect(result.current).not.toBeNull())
    expect(result.current).toEqual({ hostId: 'runtime:env-1', agent: 'claude', pairingRevision: 7 })
    // A re-pair after the menu closed does not change the pairing the dialog moves through.
    revision.current = 8
    rerender({ open: false })
    expect(result.current?.pairingRevision).toBe(7)
  })

  it('offers no move from a host the catalog has not published yet, then asks once it is', async () => {
    revision.current = undefined
    const { result } = renderHook(() =>
      useNativeChatMoveOffer('repo-1::/a', 'tab-1', { sessionId: 'chat-1', agent: 'claude' }, true)
    )
    await act(async () => {})
    expect(result.current).toBeNull()
    revision.current = 9
    act(() => revision.published.forEach((listener) => listener()))
    await waitFor(() => expect(result.current).not.toBeNull())
    expect(result.current?.pairingRevision).toBe(9)
  })
})
