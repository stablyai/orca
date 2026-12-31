import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  makeSnapshot,
  makeState,
  resetWebSessionTabsSyncTestState
} from '../../web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import {
  localStructuredSessionEpochHistoryByWorktree,
  localStructuredSessionVersionByWorktree
} from '../../local-structured-session-tabs-sync/inventory-generation-fence'
import { applyLocalStructuredSessionTabSnapshots } from '../../local-structured-session-tabs-sync/snapshot-apply'
import { beginStructuredAgentSessionTabClose } from './structured-agent-session-tab-retirement'
import { retireStructuredAgentSessionTab } from './structured-agent-session-host-tab-retirement'

const { callRuntimeRpcMock, closeSessionMock } = vi.hoisted(() => ({
  callRuntimeRpcMock: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  closeSessionMock: vi.fn<(...args: unknown[]) => Promise<unknown>>()
}))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

vi.mock('../requests/structured-agent-session-close', () => ({
  closeStructuredAgentSession: (...args: unknown[]) => closeSessionMock(...args)
}))

const WORKTREE_ID = 'repo-1::/tmp/wt-1'
const REOPENED_TAB_ID = 'agent-chat-tab-v1-0b6f3c1e-reopened'

function reopenedChatSnapshot(snapshotVersion: number): RuntimeMobileSessionTabsResult {
  return makeSnapshot(
    [
      {
        type: 'agent-session',
        id: REOPENED_TAB_ID,
        sessionId: 'S',
        agent: 'claude',
        title: 'Automation run',
        isActive: false
      }
    ],
    {
      worktree: WORKTREE_ID,
      publicationEpoch: 'structured:1',
      snapshotVersion,
      activeGroupId: 'host-group',
      activeTabId: null,
      activeTabType: null,
      tabGroups: [{ id: 'host-group', activeTabId: null, tabOrder: [REOPENED_TAB_ID] }]
    }
  )
}

function reset(): void {
  resetWebSessionTabsSyncTestState()
  localStructuredSessionVersionByWorktree.clear()
  localStructuredSessionEpochHistoryByWorktree.clear()
  callRuntimeRpcMock.mockReset()
  closeSessionMock.mockReset()
}

describe('beginStructuredAgentSessionTabClose', () => {
  beforeEach(reset)
  afterEach(reset)

  it('closes the host row a reopened local chat tab mirrors, and a pre-close frame cannot bring it back', async () => {
    const mirrored = applyLocalStructuredSessionTabSnapshots(
      makeState({ activeWorktreeId: WORKTREE_ID }),
      [reopenedChatSnapshot(1)],
      undefined,
      1
    )
    const localTabId = mirrored.unifiedTabsByWorktree[WORKTREE_ID]?.[0]?.id
    expect(localTabId).toBe('structured-agent-session-S')
    callRuntimeRpcMock.mockResolvedValue({ closed: true, retirementConfirmed: true })

    beginStructuredAgentSessionTabClose({
      target: { kind: 'local' },
      worktreeId: WORKTREE_ID,
      sessionId: 'S',
      tabId: localTabId,
      provisional: false,
      layoutOwner: {
        unifiedTabsByWorktree: mirrored.unifiedTabsByWorktree,
        groupsByWorktree: mirrored.groupsByWorktree,
        reorderUnifiedTabs: vi.fn()
      }
    })

    await vi.waitFor(() => expect(callRuntimeRpcMock).toHaveBeenCalled())
    expect(callRuntimeRpcMock).toHaveBeenCalledWith(
      { kind: 'local' },
      'session.tabs.close',
      expect.objectContaining({ tabId: REOPENED_TAB_ID, reason: 'user' })
    )
    expect(closeSessionMock).not.toHaveBeenCalled()

    const closedLocally = {
      ...mirrored,
      unifiedTabsByWorktree: { ...mirrored.unifiedTabsByWorktree, [WORKTREE_ID]: [] }
    }
    const afterStaleFrame = applyLocalStructuredSessionTabSnapshots(
      closedLocally,
      [reopenedChatSnapshot(2)],
      undefined,
      2
    )
    expect(afterStaleFrame.unifiedTabsByWorktree[WORKTREE_ID] ?? []).toEqual([])
  })

  it('treats an unconfirmed { closed: true } reply as not retired so a surviving host tab can return', async () => {
    callRuntimeRpcMock.mockResolvedValue({ closed: true })

    await expect(
      retireStructuredAgentSessionTab({
        target: { kind: 'environment', environmentId: 'paired-linux' },
        worktreeId: WORKTREE_ID,
        sessionId: 'S',
        hostTabId: REOPENED_TAB_ID
      })
    ).resolves.toBe(false)
  })
})
