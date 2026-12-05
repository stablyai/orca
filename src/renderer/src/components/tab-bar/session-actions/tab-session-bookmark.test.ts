import { describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'
import { resolveActiveTabBookmarkTarget } from './tab-session-bookmark'
import { resolveTabSessionHistorySubject } from './tab-session-history-switch'

vi.mock('./tab-session-history-switch', () => ({
  lookupTabSessionHistoryRow: vi.fn(),
  resolveTabSessionHistorySubject: vi.fn(() => ({ kind: 'chat' }))
}))

function stateWithActiveTab(tab: Record<string, unknown>): AppState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only groups and unified tabs.
  return {
    groupsByWorktree: { wt: [{ id: 'g', activeTabId: 'u1' }] },
    unifiedTabsByWorktree: { wt: [{ id: 'u1', groupId: 'g', ...tab }] }
  } as unknown as AppState
}

describe('resolveActiveTabBookmarkTarget', () => {
  it('targets a chat by its session and agent', () => {
    const state = stateWithActiveTab({
      contentType: 'agent-session',
      entityId: 'chat-session',
      agentSessionAgent: 'omp'
    })
    expect(resolveActiveTabBookmarkTarget(state, 'wt', 'g')).toEqual({
      tab: { id: 'u1', worktreeId: 'wt' },
      nativeChat: { sessionId: 'chat-session', agent: 'omp' }
    })
  })

  it('targets a terminal by its terminal tab id', () => {
    const state = stateWithActiveTab({ contentType: 'terminal', entityId: 'term-1' })
    expect(resolveActiveTabBookmarkTarget(state, 'wt', 'g')).toEqual({
      tab: { id: 'term-1', worktreeId: 'wt' }
    })
  })

  it('offers nothing for a tab History cannot list, such as a plain shell or an editor', () => {
    vi.mocked(resolveTabSessionHistorySubject).mockReturnValueOnce(null)
    expect(
      resolveActiveTabBookmarkTarget(
        stateWithActiveTab({ contentType: 'terminal', entityId: 'shell' }),
        'wt',
        'g'
      )
    ).toBeNull()
    expect(
      resolveActiveTabBookmarkTarget(
        stateWithActiveTab({ contentType: 'editor', entityId: 'file' }),
        'wt',
        'g'
      )
    ).toBeNull()
  })
})
