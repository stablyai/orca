import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { replaceTabBuckets } from '@/store/record-transitions/keyed-record-transitions'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import {
  selectVisibleAgentOrchestration,
  visibleOrchestrationWorkForTest
} from './visible-agent-orchestration'

// Perf contract: one workspace's chat tab write re-encoded every live chat's pane ID (364k encodes in
// 40 s at 2,634 chats, all thrashing a 2,048-entry memo). It must read only that workspace's chats
// and hash no session ID that already had a row, at N and at 10N chats.

function chatTab(worktreeId: string, sessionId: string, title = 'chat'): Tab {
  return makeStructuredChatTab({
    id: `slot-${sessionId}`,
    entityId: sessionId,
    groupId: `group-${worktreeId}`,
    worktreeId,
    agentSessionAgent: 'claude',
    executionHostId: 'local',
    label: title,
    createdAt: 0
  })
}

function stateWith(unifiedTabsByWorktree: AppState['unifiedTabsByWorktree']): AppState {
  return { ...useAppStore.getState(), unifiedTabsByWorktree }
}

function workForOneRetitle(chatCount: number): { encodes: number; visits: number } {
  const source: AppState['unifiedTabsByWorktree'] = {}
  for (let index = 0; index < chatCount; index += 1) {
    source[`wt-${index}`] = [chatTab(`wt-${index}`, `session-${chatCount}-${index}`)]
  }
  selectVisibleAgentOrchestration(stateWith(source))
  const before = visibleOrchestrationWorkForTest()
  const next = replaceTabBuckets(source, [
    ['wt-0', [chatTab('wt-0', `session-${chatCount}-0`, 'renamed')]]
  ])
  selectVisibleAgentOrchestration(stateWith(next))
  const after = visibleOrchestrationWorkForTest()
  return {
    encodes: after.paneKeyEncodes - before.paneKeyEncodes,
    visits: after.visits - before.visits
  }
}

it('re-reads only the changed workspace and re-encodes no live chat, at N and 10N', () => {
  for (const chatCount of [2_600, 26_000]) {
    const work = workForOneRetitle(chatCount)
    expect(work.encodes).toBe(0)
    expect(work.visits).toBeLessThanOrEqual(2)
  }
})
