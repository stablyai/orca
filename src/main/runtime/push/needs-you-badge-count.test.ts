import { describe, expect, it, vi } from 'vitest'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import {
  AgentTransitionDetector,
  type AgentPaneChange
} from '../../agent-hooks/observations/agent-transition-detector'
import {
  countNeedsYouForBadge,
  subscribeNeedsYouBadgeChanges,
  WaitingPanesTracker,
  type NeedsYouBadgeSource
} from './needs-you-badge-count'

const NOW = 1_700_000_000_000

function statusRow(overrides: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload {
  return {
    paneKey: 'tab-1:leaf-1',
    worktreeId: 'wt-1',
    state: 'waiting',
    prompt: '',
    connectionId: null,
    receivedAt: NOW - 5_000,
    stateStartedAt: NOW - 5_000,
    ...overrides
  }
}

describe('countNeedsYouForBadge', () => {
  it('counts fresh local/SSH waiting and blocked agents, bot needs-you items, and access requests', async () => {
    const source: NeedsYouBadgeSource = {
      getAgentStatusSnapshotFn: () => [
        statusRow({ paneKey: 'tab-1:a', state: 'waiting', receivedAt: NOW - 10_000 }),
        statusRow({ paneKey: 'tab-2:b', state: 'blocked', connectionId: 'ssh-conn-1' }),
        statusRow({
          paneKey: 'tab-3:c',
          state: 'waiting',
          structuredHost: 'owned',
          receivedAt: NOW - AGENT_STATUS_STALE_AFTER_MS * 2
        }),
        statusRow({ paneKey: 'tab-4:d', state: 'done' }),
        statusRow({ paneKey: 'tab-5:e', state: 'working' }),
        statusRow({
          paneKey: 'tab-6:f',
          state: 'waiting',
          receivedAt: NOW - AGENT_STATUS_STALE_AFTER_MS - 1
        }),
        statusRow({ paneKey: 'tab-7:g', state: 'waiting', restoredUnconfirmed: true }),
        statusRow({ paneKey: 'tab-8:h', state: 'waiting', providerSessionOnly: true }),
        statusRow({
          paneKey: 'tab-9:i',
          state: 'waiting',
          connectionId: 'runtime:env-1'
        })
      ],
      botItems: {
        needsYouCounts: async () => ({
          counts: { 'bot-a': 2, 'bot-b': 1 },
          othersLast: {},
          at: NOW,
          staleInMs: 60_000
        })
      },
      botAccessWatch: {
        cachedPendingCount: () => 1
      }
    }

    const result = await countNeedsYouForBadge(source, () => NOW)
    // 3 live agents + 3 bot items + 1 access request
    expect(result.count).toBe(7)
    expect(result.nextExpiryMs).toBe(60_000)
  })

  it('uses the newest row per pane so a newer done state clears an older waiting state', async () => {
    const source: NeedsYouBadgeSource = {
      getAgentStatusSnapshotFn: () => [
        statusRow({ paneKey: 'tab-1:a', state: 'waiting', receivedAt: NOW - 20_000 }),
        statusRow({ paneKey: 'tab-1:a', state: 'done', receivedAt: NOW - 1_000 })
      ]
    }

    const result = await countNeedsYouForBadge(source, () => NOW)
    expect(result.count).toBe(0)
    expect(result.nextExpiryMs).toBeUndefined()
  })

  it('tracks the earliest agent freshness expiry and handles the exact cutoff boundary', async () => {
    const source: NeedsYouBadgeSource = {
      getAgentStatusSnapshotFn: () => [statusRow({ receivedAt: NOW - AGENT_STATUS_STALE_AFTER_MS })]
    }

    await expect(countNeedsYouForBadge(source, () => NOW)).resolves.toEqual({
      count: 1,
      nextExpiryMs: 1
    })
    await expect(countNeedsYouForBadge(source, () => NOW + 1)).resolves.toEqual({
      count: 0
    })
  })

  it('reuses fresh cached bot counts and re-queries once staleInMs elapses', async () => {
    const needsYouCounts = vi.fn(async (at: number) => ({
      counts: { 'bot-a': 1 },
      othersLast: {},
      at
    }))
    const cachedBotSubtotal = {
      total: 2,
      at: NOW - 10_000,
      staleAt: NOW + 50_000
    }

    const reused = await countNeedsYouForBadge({ botItems: { needsYouCounts } }, () => NOW, {
      cachedBotSubtotal
    })
    expect(reused.count).toBe(2)
    expect(reused.nextExpiryMs).toBe(50_000)
    expect(needsYouCounts).not.toHaveBeenCalled()

    const refreshed = await countNeedsYouForBadge(
      { botItems: { needsYouCounts } },
      () => NOW + 50_000,
      { cachedBotSubtotal }
    )
    expect(refreshed.count).toBe(1)
    expect(needsYouCounts).toHaveBeenCalledTimes(1)
  })

  it('skips bot item reads and cached access requests when bots are disabled or absent', async () => {
    const needsYouCounts = vi.fn(async () => ({ counts: { 'bot-a': 2 }, othersLast: {}, at: NOW }))
    const cachedPendingCount = vi.fn(() => 3)

    const disabled = await countNeedsYouForBadge(
      {
        bots: { enabled: () => false, list: () => [{ id: 'bot-a' }] },
        botItems: { needsYouCounts },
        botAccessWatch: { cachedPendingCount }
      },
      () => NOW
    )
    const empty = await countNeedsYouForBadge(
      {
        bots: { enabled: () => true, list: () => [] },
        botItems: { needsYouCounts },
        botAccessWatch: { cachedPendingCount }
      },
      () => NOW
    )

    expect(disabled.count).toBe(0)
    expect(empty.count).toBe(0)
    expect(needsYouCounts).not.toHaveBeenCalled()
    expect(cachedPendingCount).not.toHaveBeenCalled()
  })

  it('skips a teammate’s own waiting terminal and unplaced terminals, matching alerts, while counting chats', async () => {
    const teammateWorkspace = personWorkspaceKey({
      folderWorkspaceId: 'folder-1',
      botId: 'bot-1',
      accountId: 'acct-mate'
    })
    const resolvedPaneKey = makePaneKey('tab-resolved', '11111111-1111-4111-8111-111111111111')
    const rows = [
      statusRow({ paneKey: 'tab-owner:a', worktreeId: 'wt-owner' }),
      statusRow({ paneKey: 'tab-mate:b', worktreeId: teammateWorkspace }),
      statusRow({ paneKey: 'tab-unplaced:c', worktreeId: undefined }),
      statusRow({ paneKey: resolvedPaneKey, worktreeId: undefined }),
      statusRow({ paneKey: chatPaneKey('sess-1'), worktreeId: undefined })
    ]
    const detector = new AgentTransitionDetector({
      resolveTabWorktreeId: (tabId) => (tabId === 'tab-resolved' ? 'wt-owner' : undefined),
      subscribeToPtyExit: () => () => {},
      now: () => NOW
    })

    const result = await countNeedsYouForBadge(
      {
        getAgentStatusSnapshotFn: () => rows,
        agentTransitions: detector
      },
      () => NOW
    )
    // owner terminal + tab-resolved owner terminal + structured chat; teammate & unplaced skipped.
    expect(result.count).toBe(3)
  })
})

describe('subscribeNeedsYouBadgeChanges', () => {
  it('updates panes incrementally on transitions, ownership release, freshness renewals, and bot writes, and skips inactive hosts', () => {
    let transitionListener: ((change: AgentPaneChange) => void) | null = null
    let freshnessListener: ((paneKey: string) => void) | null = null
    let botsWrittenListener: (() => void) | null = null
    let clientEventListener: ((event: RuntimeClientEvent) => void) | null = null
    const rowsByPane = new Map<string, AgentStatusIpcPayload[]>([
      ['owned-pane', [statusRow({ paneKey: 'owned-pane', structuredHost: 'owned' })]],
      [
        'expired-codex',
        [
          statusRow({
            paneKey: 'expired-codex',
            agentType: 'codex',
            receivedAt: NOW - AGENT_STATUS_STALE_AFTER_MS - 10
          })
        ]
      ]
    ])
    let active = false
    const waitingPanes = new WaitingPanesTracker()
    waitingPanes.seed([...rowsByPane.values()].flat(), NOW)

    const onChange = vi.fn()
    const onBotSubtotalSnapshot = vi.fn()
    const onBotSubtotalInvalidated = vi.fn()
    const getAgentStatusRowsForPane = vi.fn((paneKey: string) => rowsByPane.get(paneKey) ?? [])

    const stop = subscribeNeedsYouBadgeChanges(
      {
        getAgentStatusRowsForPane,
        agentTransitions: {
          subscribeHostLists: (listener) => {
            transitionListener = listener
            return () => {}
          },
          subscribeFreshness: (listener) => {
            freshnessListener = listener
            return () => {}
          }
        },
        onBotsWritten: (listener) => {
          botsWrittenListener = listener
          return () => {}
        },
        onClientEvent: (listener) => {
          clientEventListener = listener
          return () => {}
        }
      },
      {
        isActive: () => active,
        onChange,
        onBotSubtotalSnapshot,
        onBotSubtotalInvalidated,
        waitingPanes,
        clock: () => NOW
      }
    )

    // Inactive host (no live iOS badge targets): zero per-pane reads or scope reads.
    const countsTrap = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new Error('must not inspect bot counts when inactive')
        }
      }
    )
    clientEventListener!({
      type: 'botsChanged',
      kinds: ['items'],
      needsYou: { counts: countsTrap, at: NOW }
    })
    freshnessListener!('expired-codex')
    botsWrittenListener!()
    expect(onChange).not.toHaveBeenCalled()
    expect(getAgentStatusRowsForPane).not.toHaveBeenCalled()

    active = true
    const workspace = { worktreeId: 'wt-1', sshHostId: null }

    // Non-needs-you move is ignored in O(1) without reading rows.
    transitionListener!({
      kind: 'moved',
      paneKey: 'tab-9:idle',
      workspace,
      from: 'working',
      to: 'done',
      at: NOW,
      transition: 'turn-finished'
    })
    expect(getAgentStatusRowsForPane).not.toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()

    // Owned structured waiter released to held arms expiry and recounts.
    rowsByPane.set('owned-pane', [statusRow({ paneKey: 'owned-pane', structuredHost: 'held' })])
    transitionListener!({
      kind: 'observed',
      paneKey: 'owned-pane',
      workspace,
      phase: 'needs-you',
      at: NOW
    })
    expect(onChange).toHaveBeenCalledTimes(1)

    // Freshness-only Codex observation revives an expired waiter.
    rowsByPane.set('expired-codex', [
      statusRow({ paneKey: 'expired-codex', agentType: 'codex', receivedAt: NOW })
    ])
    freshnessListener!('expired-codex')
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(waitingPanes.reconcile(NOW).count).toBe(2)

    // Untracked waiting observation (e.g. permission title preceded the first waiting hook) is admitted.
    rowsByPane.set('title-first', [statusRow({ paneKey: 'title-first', receivedAt: NOW })])
    transitionListener!({
      kind: 'observed',
      paneKey: 'title-first',
      workspace,
      phase: 'needs-you',
      at: NOW
    })
    expect(onChange).toHaveBeenCalledTimes(3)
    expect(waitingPanes.reconcile(NOW).count).toBe(3)

    // Bot item snapshot and final bot write.
    const snapshot = { counts: { 'bot-1': 2 }, at: NOW, staleInMs: 30_000 }
    clientEventListener!({ type: 'botsChanged', kinds: ['items'], needsYou: snapshot })
    botsWrittenListener!()
    expect(onBotSubtotalSnapshot).toHaveBeenCalledWith({
      total: 2,
      at: NOW,
      staleAt: NOW + 30_000,
      botsEnabled: true,
      botsSignature: null
    })
    expect(onBotSubtotalInvalidated).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledTimes(5)

    stop()
  })
})
