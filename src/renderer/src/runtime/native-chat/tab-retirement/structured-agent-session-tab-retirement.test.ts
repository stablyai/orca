import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPaletteChatNames } from '@/components/cmd-j/palette-chat-names'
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
import type { AgentSessionStatusEvent } from '#shared/agent-session/agent-session-wire'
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

/** A naming frame giving each chat a `[workspace, updatedAt]` place, or none. */
function namingFrame(
  places: Record<string, [string, number] | null>,
  part?: 'only' | 'first' | 'middle' | 'last'
): Extract<AgentSessionStatusEvent, { type: 'snapshot' }> {
  const ids = Object.keys(places)
  const workspaces = [...new Set(ids.flatMap((id) => places[id]?.[0] ?? []))]
  return {
    type: 'snapshot',
    sessions: [],
    namingActiveSessionIds: [],
    conversationNames: ids.map((sessionId) => ({
      sessionId,
      conversationName: `Chat ${sessionId}`,
      forkedFrom: null
    })),
    chatPlaces: {
      workspaces,
      positions: ids.flatMap((id) => {
        const place = places[id]
        return place ? [workspaces.indexOf(place[0]), place[1]] : [-1, 0]
      }),
      ...(part ? { part } : {})
    }
  }
}

const statusFrame = (sessionId: string, workspaceId: string, updatedAt: number) => ({
  type: 'status',
  session: { sessionId, workspaceId, agent: 'codex', status: 'idle', latestPrompt: '', updatedAt }
})

/** The local host's status stream, with what its feed keeps of saved chats' places. */
function stubStatusStream() {
  let send = (_result: unknown, _runtimeId?: string): void => {}
  let opened = 0
  vi.stubGlobal('window', {
    api: {
      runtime: {
        subscribe: (_request: unknown, onResponse: (response: unknown) => void) => {
          opened += 1
          send = (result, runtimeId = 'runtime-1') =>
            onResponse({ ok: true, result, _meta: { runtimeId } })
          return { unsubscribe: () => {} }
        }
      }
    }
  })
  const feed = getStructuredAgentSessionStatusFeed({ kind: 'local' })
  const read = () => {
    const places = feed.getChatPlaces()
    return (
      places &&
      Object.fromEntries(
        [...places.byId].map(([id, { workspace, updatedAt }]) => [id, [workspace.id, updatedAt]])
      )
    )
  }
  return {
    feed,
    read,
    emit: (result: unknown, runtimeId?: string) => send(result, runtimeId),
    opened: () => opened
  }
}

function reset(): void {
  vi.unstubAllGlobals()
  resetStructuredAgentSessionStatusFeedsForTests()
  resetWebSessionTabsSyncTestState()
  localStructuredSessionVersionByWorktree.clear()
  localStructuredSessionEpochHistoryByWorktree.clear()
  callRuntimeRpcMock.mockReset()
  closeSessionMock.mockReset()
}

describe('beginStructuredAgentSessionTabClose', () => {
  beforeEach(reset)
  afterEach(reset)

  it('shows a chat moved between the first search and following its host', async () => {
    const { feed, emit } = stubStatusStream()
    feed.activate()
    await Promise.resolve()
    emit(namingFrame({ a: ['before', 1] }, 'only'))
    const palette = createPaletteChatNames()
    const scope = new Set(['local\nbefore', 'local\nafter'])
    const search = () =>
      palette.getNames().search('Chat a', ['local'], new Map(), scope, new Set(), 3).chats[0]
    expect(search()?.workspaceId).toBe('before')
    const initial = palette.getNames()
    emit({ type: 'place', sessionId: 'a', workspaceId: 'after', lastUsedAt: 1 })
    palette.followOnly(['local'])
    expect(search()?.workspaceId).toBe('after')
    expect(palette.getNames()).not.toBe(initial)
    palette.followOnly([])
  })

  it('finds a saved chat by its own title with dotless Turkish ı', async () => {
    const { feed, emit } = stubStatusStream()
    feed.activate()
    await Promise.resolve()
    emit(namingFrame({ ışık: [WORKTREE_ID, 1] }, 'only'))
    const names = createPaletteChatNames().getNames()
    const scope = new Set([`local\n${WORKTREE_ID}`])
    expect(names.search('Chat ışık', ['local'], new Map(), scope, new Set(), 3).count).toBe(1)
  })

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

  it('keeps saved chat places true to the host across replays, deletes and late statuses', async () => {
    const stream = stubStatusStream()
    const { feed, read, emit } = stream
    const wakes: (string[] | null)[] = []
    feed.subscribeChatPlaces((change) => wakes.push(change && [...change]))
    feed.activate()
    await Promise.resolve()

    emit(namingFrame({ a: ['ws-1', 1], b: ['ws-2', 2], draft: null }, 'only'))
    // A status's time is another clock, so it never becomes a chat's age.
    emit(statusFrame('a', 'ws-1', 5))
    emit(statusFrame('draft', 'ws-1', 5))
    emit({ type: 'removed', sessionIds: ['a'] })
    expect(read()).toEqual({ a: ['ws-1', 1], b: ['ws-2', 2] })
    expect(wakes).toEqual([null])

    // The host admits a started chat by its name note; one it deleted never comes back.
    emit(namingFrame({ draft: ['ws-3', 6] }))
    emit({ type: 'removed', sessionIds: ['a'], deletedSessionIds: ['a'] })
    emit(statusFrame('a', 'ws-1', 7))
    emit(statusFrame('b', 'ws-1', 8))
    expect(read()).toEqual({ b: ['ws-1', 2], draft: ['ws-3', 6] })
    expect(wakes).toEqual([null, ['draft'], ['a'], ['b']])

    expect([...feed.getChatPlaces()!.workspaces.keys()]).toEqual(['ws-3', 'ws-1'])

    // Only an id the same notice removes is deleted, and only a known part mark replaces.
    emit({ type: 'removed', sessionIds: ['draft'], deletedSessionIds: ['b'] })
    emit({ ...namingFrame({}), chatPlaces: { workspaces: [], positions: [], part: 'x' } })
    const quoted = namingFrame({ b: ['ws-9', 9] })
    emit({ ...quoted, chatPlaces: { ...quoted.chatPlaces, positions: ['0', 9] } })
    emit(statusFrame('b', '', 9))

    // A bad patch changes nothing; a bad replacement on the same subscription leaves nothing stale.
    const bad = namingFrame({ b: ['ws-9', 9] }, 'only')
    bad.chatPlaces!.positions = [4, 9]
    emit({ ...bad, chatPlaces: { ...bad.chatPlaces, part: undefined } })
    expect(read()).toEqual({ b: ['ws-1', 2], draft: ['ws-3', 6] })
    emit(bad)
    expect(read()).toBeNull()
    emit(namingFrame({ a: ['ws-1', 1] }, 'first'))
    const unknown = namingFrame({ b: ['ws-1', 1] })
    emit({ ...unknown, chatPlaces: { ...unknown.chatPlaces, part: 'x' } })
    emit(namingFrame({ c: ['ws-1', 1] }, 'last'))
    expect(read()).toBeNull()
    emit(namingFrame({ b: ['ws-1', 9] }, 'only'))
    expect(read()).toEqual({ b: ['ws-1', 9] })

    // A chat's own place moves its age alone, admits a started chat, and leaves naming as it was.
    emit({ ...namingFrame({}), namingActiveSessionIds: ['b'] })
    emit({ type: 'place', sessionId: 'b', workspaceId: 'ws-1', lastUsedAt: 12 })
    emit({ type: 'place', sessionId: 'new', workspaceId: 'ws-2', lastUsedAt: 13 })
    emit({ type: 'place', sessionId: 'b', workspaceId: 7, lastUsedAt: 14 })
    expect(read()).toEqual({ b: ['ws-1', 12], new: ['ws-2', 13] })
    expect(feed.getNamingActive('b')).toBe(true)

    // A list sent in parts takes over with its last one, and nothing sent in between is undone.
    emit(namingFrame({ a: ['ws-1', 1], b: ['ws-1', 9], c: ['ws-3', 3] }, 'only'))
    emit(namingFrame({ a: ['ws-1', 1] }, 'first'))
    emit(statusFrame('b', 'ws-1', 20))
    emit(namingFrame({ c: ['ws-4', 3] }))
    emit({ type: 'removed', sessionIds: ['a'], deletedSessionIds: ['a'] })
    expect(read()).toEqual({ b: ['ws-1', 9], c: ['ws-4', 3] })
    emit({ type: 'end' })
    expect(read()).toEqual({ b: ['ws-1', 9], c: ['ws-4', 3] })
    feed.activate()
    await vi.waitFor(() => expect(stream.opened()).toBe(2))
    emit(namingFrame({ c: ['ws-4', 3] }, 'first'))
    emit(statusFrame('d', 'ws-0', 30))
    emit(statusFrame('gone', 'ws-0', 30))
    emit({ type: 'place', sessionId: 'c', workspaceId: 'ws-4', lastUsedAt: 6 })
    emit(namingFrame({ d: ['ws-5', 4] }, 'middle'))
    expect(read()).toEqual({ b: ['ws-1', 9], c: ['ws-4', 6] })
    emit(namingFrame({ e: ['ws-6', 5] }, 'last'))
    expect(read()).toEqual({ c: ['ws-4', 6], d: ['ws-5', 4], e: ['ws-6', 5] })

    emit({ type: 'snapshot', sessions: [] }, 'runtime-2')
    expect(read()).toBeNull()
  })

  it('takes nothing from a snapshot whose places break off halfway', async () => {
    const { feed, read, emit } = stubStatusStream()
    feed.activate()
    await Promise.resolve()
    emit(namingFrame({ a: ['ws-1', 1], b: ['ws-1', 2] }, 'only'))

    const half = namingFrame({ a: ['ws-2', 3], b: ['ws-2', 4] })
    half.chatPlaces!.positions[2] = 4
    half.conversationNames![0]!.conversationName = 'Half'
    emit({ ...half, namingActiveSessionIds: undefined })
    expect(read()).toEqual({ a: ['ws-1', 1], b: ['ws-1', 2] })
    expect(feed.getNamingSnapshot().get('a')?.conversationName).toBe('Chat a')
  })
})
