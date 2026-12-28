import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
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
import {
  getStructuredAgentSessionStatusFeed,
  resetStructuredAgentSessionStatusFeedsForTests
} from '../status/structured-agent-session-status-feed'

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
    callRuntimeRpcMock.mockResolvedValue({ closed: true })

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

  it('tracks interned chat places across reconnect replay, close vs delete, malformed frames, old hosts and ordinary status', async () => {
    const prevWindow = globalThis.window
    let emitFeed!: (result: unknown, runtimeId?: string) => void
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test installs local runtime subscribe for status feed places verification.
    ;(globalThis as unknown as { window: Record<string, unknown> }).window = {
      api: {
        runtime: {
          subscribe: (
            _req: unknown,
            onResponse: (res: { ok: true; result: unknown; _meta: { runtimeId: string } }) => void
          ) => {
            emitFeed = (result, runtimeId = 'rt-1') =>
              onResponse({ ok: true, result, _meta: { runtimeId } })
            return { unsubscribe: () => {} }
          }
        }
      }
    }
    const feed = getStructuredAgentSessionStatusFeed({ kind: 'local' })
    const paletteChanges: (ReadonlySet<string> | null)[] = []
    const statusChanges: (ReadonlySet<string> | null)[] = []
    const stopPalette = feed.subscribeChatPlaces((change) => paletteChanges.push(change))
    const stopStatus = feed.subscribe((change) => statusChanges.push(change))
    let release = feed.activate()
    try {
      await Promise.resolve()
      emitFeed({
        type: 'snapshot',
        sessions: [],
        namingActiveSessionIds: [],
        conversationNames: [
          { sessionId: 'c-live', conversationName: 'Live chat', agent: 'codex', forkedFrom: null },
          {
            sessionId: 'c-closed',
            conversationName: 'Closed chat',
            agent: 'codex',
            forkedFrom: null
          },
          {
            sessionId: 'c-remote',
            conversationName: 'Remote chat',
            agent: 'codex',
            forkedFrom: null
          }
        ],
        chatPlaces: {
          workspaces: ['ws-a', 'ws-b'],
          positions: [[0, 1_000], [1, 900], null],
          replace: true
        }
      })
      expect(feed.getChatPlacesSnapshot().supported).toBe(true)
      expect(feed.getChatPlacesSnapshot().workspaces).toEqual(['ws-a', 'ws-b'])
      expect(feed.getChatPlacesSnapshot().places.get('c-live')).toEqual({
        workspaceIndex: 0,
        updatedAt: 1_000
      })
      expect(feed.getChatPlacesSnapshot().places.get('c-closed')).toEqual({
        workspaceIndex: 1,
        updatedAt: 900
      })
      expect(feed.getChatPlacesSnapshot().places.has('c-remote')).toBe(false)
      expect(paletteChanges).toEqual([null])

      // Retained status snapshot is ignored for places (never revives c-remote).
      paletteChanges.length = 0
      emitFeed({
        type: 'snapshot',
        sessions: [
          {
            sessionId: 'c-remote',
            workspaceId: 'ws-remote',
            agent: 'codex',
            status: 'idle',
            latestPrompt: '',
            updatedAt: 2_000
          }
        ]
      })
      expect(feed.getChatPlacesSnapshot().places.has('c-remote')).toBe(false)
      expect(paletteChanges).toEqual([])

      // Ordinary status updates age without bumping namingRevision or waking palette readers.
      const namingRevBefore = feed.getNamingRevision()
      statusChanges.length = 0
      paletteChanges.length = 0
      emitFeed({
        type: 'status',
        session: {
          sessionId: 'c-live',
          workspaceId: 'ws-a',
          agent: 'codex',
          status: 'working',
          latestPrompt: 'hello',
          conversationName: 'Live chat',
          forkedFrom: null,
          updatedAt: 3_000
        }
      })
      expect(feed.getChatPlacesSnapshot().places.get('c-live')).toEqual({
        workspaceIndex: 0,
        updatedAt: 3_000
      })
      expect(feed.getNamingRevision()).toBe(namingRevBefore)
      expect(paletteChanges).toEqual([])
      expect(statusChanges.length).toBe(1)

      // Stale status never revives a rejected record.
      emitFeed({
        type: 'status',
        session: {
          sessionId: 'c-remote',
          workspaceId: 'ws-remote',
          agent: 'codex',
          status: 'idle',
          latestPrompt: '',
          updatedAt: 4_000
        }
      })
      expect(feed.getChatPlacesSnapshot().places.has('c-remote')).toBe(false)

      // Close keeps place; delete drops only deletedSessionIds while keeping name for fork-source lookups.
      paletteChanges.length = 0
      emitFeed({ type: 'removed', sessionIds: ['c-closed'] })
      expect(feed.getChatPlacesSnapshot().places.has('c-closed')).toBe(true)
      expect(paletteChanges).toEqual([])

      emitFeed({ type: 'removed', sessionIds: ['c-live'], deletedSessionIds: ['c-live'] })
      expect(feed.getChatPlacesSnapshot().places.has('c-live')).toBe(false)
      expect(feed.getNamingSnapshot().get('c-live')?.conversationName).toBe('Live chat')
      expect(paletteChanges).toEqual([new Set(['c-live'])])

      // Malformed remote chatPlaces patch is ignored.
      paletteChanges.length = 0
      emitFeed({
        type: 'snapshot',
        sessions: [],
        namingActiveSessionIds: [],
        conversationNames: [
          {
            sessionId: 'c-closed',
            conversationName: 'Closed chat',
            agent: 'codex',
            forkedFrom: null
          }
        ],
        chatPlaces: { workspaces: ['ws-x'], positions: [[99, Number.NaN]] }
      })
      expect(feed.getChatPlacesSnapshot().places.get('c-closed')).toEqual({
        workspaceIndex: 1,
        updatedAt: 900
      })
      expect(paletteChanges).toEqual([])

      // Transient loss and last release retain places; empty initial frame resets membership.
      emitFeed({ type: 'end' })
      release()
      expect(feed.getChatPlacesSnapshot().supported).toBe(true)
      expect(feed.getChatPlacesSnapshot().places.has('c-closed')).toBe(true)

      release = feed.activate()
      await Promise.resolve()
      paletteChanges.length = 0
      emitFeed({
        type: 'snapshot',
        sessions: [],
        namingActiveSessionIds: [],
        chatPlaces: { workspaces: [], positions: [], replace: true }
      })
      expect(feed.getChatPlacesSnapshot().supported).toBe(true)
      expect(feed.getChatPlacesSnapshot().places.size).toBe(0)
      expect(feed.getChatPlacesSnapshot().workspaces).toEqual([])
      expect(paletteChanges).toEqual([null])

      // Runtime identity change discards places, and missing chatPlaces on a fresh subscription disables support.
      emitFeed(
        {
          type: 'snapshot',
          sessions: [],
          namingActiveSessionIds: [],
          conversationNames: [
            { sessionId: 'c-new', conversationName: 'New', agent: 'codex', forkedFrom: null }
          ],
          chatPlaces: { workspaces: ['ws-z'], positions: [[0, 5_000]], replace: true }
        },
        'rt-1'
      )
      expect(feed.getChatPlacesSnapshot().places.has('c-new')).toBe(true)
      emitFeed({ type: 'snapshot', sessions: [] }, 'rt-2')
      expect(feed.getChatPlacesSnapshot().supported).toBe(false)
      expect(feed.getChatPlacesSnapshot().places.size).toBe(0)

      release()
      release = feed.activate()
      await Promise.resolve()
      emitFeed({ type: 'snapshot', sessions: [], namingActiveSessionIds: [] }, 'rt-2')
      expect(feed.getChatPlacesSnapshot().supported).toBe(false)
    } finally {
      stopPalette()
      stopStatus()
      release()
      resetStructuredAgentSessionStatusFeedsForTests()
      globalThis.window = prevWindow
    }
  })
})
