import { describe, expect, it, vi } from 'vitest'
import { readAgentSessionHistoryModalRequest } from './agent-session-history-modal'

vi.mock('@/store/index', () => ({ useAppStore: {} }))

describe('readAgentSessionHistoryModalRequest', () => {
  it('opens an unbound history search instead of resuming into the caller chat', () => {
    expect(
      readAgentSessionHistoryModalRequest({
        mode: 'browse',
        initialQuery: '  roadmap  ',
        worktreeId: 'wt-original',
        chatTabId: 'tab-original',
        agent: 'codex'
      })
    ).toEqual({ mode: 'browse', initialQuery: 'roadmap' })
    expect(
      readAgentSessionHistoryModalRequest({
        worktreeId: 'wt-original',
        chatTabId: 'tab-original',
        initialQuery: 'same scope',
        agent: 'codex',
        alongside: true
      })
    ).toEqual({
      workspace: { worktreeId: 'wt-original' },
      chatTabId: 'tab-original',
      initialQuery: 'same scope',
      agent: 'codex',
      alongside: true
    })
  })

  it('rejects empty browse requests even if resume fields are present', () => {
    expect(
      readAgentSessionHistoryModalRequest({
        mode: 'browse',
        initialQuery: '  ',
        worktreeId: 'wt-original',
        chatTabId: 'tab-original'
      })
    ).toBeNull()
  })
})
