import { describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { Bot } from '#shared/bot-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { hasActivityInboxAgentAttention } from './activity-inbox'
import { agentEntriesOf, type AgentEntryCache } from './activity-inbox-agent-entries'

const NOW = 1_000_000

const TEST_BOT = {
  id: 'bot-1',
  name: 'Helper Bot',
  hostId: 'host-1',
  folderWorkspaceId: 'wt-bot'
} as unknown as Bot

function entry(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  return {
    state: 'done',
    prompt: 'task',
    updatedAt: NOW,
    stateStartedAt: NOW - 1000,
    agentType: 'claude',
    paneKey: 'tab-1:leaf-1',
    terminalTitle: 'claude',
    stateHistory: [],
    ...overrides
  }
}

function source(
  entries: Record<string, AgentStatusEntry>,
  acked: Record<string, number> = {}
): Parameters<typeof hasActivityInboxAgentAttention>[0] {
  const map = new Map(Object.entries(entries))
  const statuses = Object.assign(map, {
    projection: { rowWorktree: (paneKey: string) => (paneKey in entries ? 'wt-bot' : null) }
  })
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scan reads only entries(), get() and projection.rowWorktree.
    agentStatusByPaneKey: statuses as unknown as AppState['agentStatusByPaneKey'],
    migrationUnsupportedByPtyId: {},
    acknowledgedAgentsByPaneKey: acked,
    activityClearedAtByPaneKey: {}
  }
}

describe('completed bot chats in Activity inbox', () => {
  it('lights the Activity dot for an unread completed bot turn and clears once read', () => {
    const isBotRow = (worktreeId: string): boolean => worktreeId === 'wt-bot'
    expect(hasActivityInboxAgentAttention(source({ a: entry() }), NOW, isBotRow)).toBe(true)
    expect(hasActivityInboxAgentAttention(source({ a: entry() }, { a: NOW }), NOW, isBotRow)).toBe(
      false
    )
  })

  it('keeps orphaned completed bot rows out of the Activity dot', () => {
    const isBotRow = (): boolean => true
    const isOrphanedRow = (): boolean => true
    expect(
      hasActivityInboxAgentAttention(source({ a: entry() }), NOW, isBotRow, isOrphanedRow)
    ).toBe(false)
  })

  it('keeps anchorless silent bot turns out of the Activity dot', () => {
    const isBotRow = (): boolean => true
    expect(
      hasActivityInboxAgentAttention(
        source({ a: entry({ state: 'done', attentionTurnAt: 0 }) }),
        NOW,
        isBotRow
      )
    ).toBe(false)
  })

  it('lists an unread completed bot turn in agentEntriesOf with its matching Bot', () => {
    const thread = {
      paneKey: 'tab-1:leaf-1',
      unread: true,
      latestTimestamp: NOW,
      worktree: { id: folderWorkspaceKey(TEST_BOT.folderWorkspaceId), hostId: TEST_BOT.hostId },
      paneEntry: entry({ state: 'done' }),
      events: []
    } as unknown as AgentPaneThread
    const cache: AgentEntryCache = new WeakMap()
    const entries = agentEntriesOf([thread], [TEST_BOT], cache)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      kind: 'agent',
      key: 'agent:tab-1:leaf-1',
      ask: false,
      read: false,
      bot: TEST_BOT
    })
  })
})
