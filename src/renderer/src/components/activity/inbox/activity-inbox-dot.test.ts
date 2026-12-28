import { describe, expect, it } from 'vitest'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { paneKeyLeaf } from '#shared/agent-session/view/chat-read-mark-move'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { indexLoadedChatReadMarks } from '@/store/slices/agent-status/structured-sessions/chat-read-mark-aliases'
import { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { isOrphanedCompletedActivityChat } from '../events/activity-live-pane-builder'
import { hasActivityInboxAgentAttention } from './activity-inbox'

const NOW = 10_000

function makeEntry(overrides: Partial<AgentStatusEntry> & { paneKey: string }): AgentStatusEntry {
  return {
    state: 'done',
    prompt: 'hello',
    updatedAt: NOW - 1000,
    stateStartedAt: NOW - 1000,
    stateHistory: [],
    connectionId: null,
    ...overrides
  }
}

function makeSource(entries: Record<string, AgentStatusEntry>) {
  const agentStatusByPaneKey = new AcceptedAgentStatuses(new Map(Object.entries(entries)))
  Object.defineProperty(agentStatusByPaneKey, 'projection', {
    value: {
      rowWorktree: (paneKey: string) =>
        entries[paneKey] ? 'repo::/tmp/deleted-worktree' : undefined,
      rowOwnersRevision: () => 0,
      row: () => undefined
    }
  })
  return {
    agentStatusByPaneKey,
    migrationUnsupportedByPtyId: {},
    acknowledgedAgentsByPaneKey: {},
    activityClearedAtByPaneKey: {}
  }
}

describe('hasActivityInboxAgentAttention', () => {
  it('applies a restored tab clear time only to earlier or equal outcomes in the same chat', ({
    onTestFinished
  }) => {
    const chat = chatPaneKey('session-2')
    const oldTab = `agent-chat-tab-v1-abc:${paneKeyLeaf(chat)}`
    const empty = {
      acknowledgedAgentsByPaneKey: {},
      manuallyUnreadTurnsByPaneKey: {},
      activityClearedAtByPaneKey: {}
    }
    const activityClearedAtByPaneKey = { [chat]: NOW - 1500, [oldTab]: NOW - 500 }
    onTestFinished(() => indexLoadedChatReadMarks(empty, false))
    indexLoadedChatReadMarks({ ...empty, activityClearedAtByPaneKey }, false)

    function attention(
      paneKey: string,
      stateStartedAt: number,
      state: AgentStatusEntry['state'] = 'done'
    ): boolean {
      const stateSource = makeSource({
        [paneKey]: makeEntry({ paneKey, state, stateStartedAt, updatedAt: stateStartedAt })
      })
      return hasActivityInboxAgentAttention({ ...stateSource, activityClearedAtByPaneKey }, NOW)
    }

    expect(attention(chat, NOW - 1000)).toBe(false)
    expect(attention(chat, NOW - 500)).toBe(false)
    expect(attention(chat, NOW - 100)).toBe(true)
    expect(attention(chatPaneKey('session-3'), NOW - 1000)).toBe(true)
    expect(attention(chat, NOW - 1000, 'waiting')).toBe(true)
  })

  it('skips orphaned settled outcomes and failures while keeping live asks lit', () => {
    const chat = chatPaneKey('session-orphan')
    const doneSource = makeSource({ [chat]: makeEntry({ paneKey: chat, state: 'done' }) })
    expect(
      hasActivityInboxAgentAttention(doneSource, NOW, null, (worktreeId, entry) => {
        return worktreeId === 'repo::/tmp/deleted-worktree' && entry.paneKey === chat
      })
    ).toBe(false)
    expect(hasActivityInboxAgentAttention(doneSource, NOW, null, () => false)).toBe(true)

    const failedDoneSource = makeSource({
      [chat]: makeEntry({
        paneKey: chat,
        state: 'done',
        mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: NOW - 1000 }
      })
    })
    expect(hasActivityInboxAgentAttention(failedDoneSource, NOW, null, () => true)).toBe(false)

    const waitingSource = makeSource({
      [chat]: makeEntry({ paneKey: chat, state: 'waiting' })
    })
    expect(hasActivityInboxAgentAttention(waitingSource, NOW, null, () => true)).toBe(true)
  })
})

describe('isOrphanedCompletedActivityChat', () => {
  const baseArgs = () => ({
    missingWorktree: true,
    isChatPane: true,
    entry: makeEntry({ paneKey: chatPaneKey('session-orphan'), state: 'done' }),
    worktreeId: 'repo::/tmp/deleted-worktree',
    tabHostId: 'local' as const,
    worktreeMap: new Map(),
    repos: [],
    hasLivePty: false,
    orchestration: undefined,
    rowOrchestration: undefined
  })

  it('returns true only when checkout is confirmed absent and nothing remains live', () => {
    expect(isOrphanedCompletedActivityChat(baseArgs())).toBe(true)
    expect(isOrphanedCompletedActivityChat({ ...baseArgs(), missingWorktree: false })).toBe(false)
    expect(isOrphanedCompletedActivityChat({ ...baseArgs(), isChatPane: false })).toBe(false)
    expect(
      isOrphanedCompletedActivityChat({
        ...baseArgs(),
        entry: makeEntry({ paneKey: chatPaneKey('session-orphan'), state: 'working' })
      })
    ).toBe(false)
    expect(
      isOrphanedCompletedActivityChat({
        ...baseArgs(),
        entry: makeEntry({
          paneKey: chatPaneKey('session-orphan'),
          state: 'done',
          structuredHostOwned: true
        })
      })
    ).toBe(false)
    expect(isOrphanedCompletedActivityChat({ ...baseArgs(), hasLivePty: true })).toBe(false)
    expect(
      isOrphanedCompletedActivityChat({
        ...baseArgs(),
        orchestration: { taskId: 't', dispatchId: 'd', dispatchStatus: 'dispatched' }
      })
    ).toBe(false)
    expect(
      isOrphanedCompletedActivityChat({
        ...baseArgs(),
        rowOrchestration: { taskId: 't', dispatchId: 'd', dispatchStatus: 'dispatched' }
      })
    ).toBe(false)
    expect(isOrphanedCompletedActivityChat({ ...baseArgs(), tabHostId: undefined })).toBe(false)
  })
})
