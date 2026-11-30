import { describe, expect, it, vi } from 'vitest'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { structuredSessionSelectionController } from '@/lib/agent-session/options/structured-agent-session-selection-controller'
import {
  orchestrationSessionWorkersFeedCountForTests,
  rereadOrchestrationSessionWorkersOnNewRow
} from '@/lib/orchestration-session-workers'
import { retireRemovedNativeChatTabs } from './native-chat-removed-tab-retirement'

// The host read never answers: only the feed's registration matters here.
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: () => new Promise(() => {})
}))

const LOCAL = { kind: 'local' } as const

function chatTab(id: string, sessionId: string): Tab {
  return {
    id,
    entityId: sessionId,
    groupId: 'group',
    worktreeId: 'wt',
    executionHostId: 'local',
    contentType: 'agent-session',
    agentSessionAgent: 'claude',
    label: 'chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

describe('retireRemovedNativeChatTabs', () => {
  it("disposes a removed chat's worker feed and selection controller, keeping them while another tab shows it", () => {
    rereadOrchestrationSessionWorkersOnNewRow(LOCAL, 'session-1')
    const controller = structuredSessionSelectionController(LOCAL, 'session-1', 'claude')
    const feeds = orchestrationSessionWorkersFeedCountForTests()

    const first = chatTab('tab-1', 'session-1')
    const second = chatTab('tab-2', 'session-1')
    retireRemovedNativeChatTabs({ wt: [first, second] }, { wt: [second] }, 'wt', {})
    expect(orchestrationSessionWorkersFeedCountForTests()).toBe(feeds)
    expect(structuredSessionSelectionController(LOCAL, 'session-1', 'claude')).toBe(controller)

    retireRemovedNativeChatTabs({ wt: [second] }, { wt: [] }, 'wt', {})
    expect(orchestrationSessionWorkersFeedCountForTests()).toBe(feeds - 1)
    expect(structuredSessionSelectionController(LOCAL, 'session-1', 'claude')).not.toBe(controller)
  })
})
