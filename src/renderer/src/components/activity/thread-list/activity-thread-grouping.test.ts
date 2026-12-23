import { describe, expect, it } from 'vitest'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { createActivityThreadSearchMatcher } from './activity-thread-grouping'

function makeThread(displayName: string): AgentPaneThread {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial fixture holding only the fields the search text reads.
  return {
    paneKey: 'tab-1:leaf-1',
    paneTitle: 'Seeded thread',
    worktree: { id: 'repo::wt', repoId: 'repo', path: '/tmp/wt', branch: displayName, displayName },
    repo: null,
    tab: { id: 'tab-1', title: 'Seeded thread' },
    agentType: 'claude' as const,
    currentAgentState: null,
    currentAgentEntry: null,
    responsePreview: '',
    latestTimestamp: 1_000,
    latestEvent: null,
    events: [],
    unread: false
  } as unknown as AgentPaneThread
}

describe('createActivityThreadSearchMatcher', () => {
  it('finds a worktree whose stored (NFD) name is typed composed (NFC)', () => {
    const nfdName = '한글폴더'.normalize('NFD')
    const thread = makeThread(nfdName)

    expect(createActivityThreadSearchMatcher('한글폴더')(thread)).toBe(true)
    expect(createActivityThreadSearchMatcher(nfdName)(thread)).toBe(true)
    expect(createActivityThreadSearchMatcher('unrelated-term')(thread)).toBe(false)
  })
})
