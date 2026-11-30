import { describe, expect, it } from 'vitest'
import { normalizeAgentStatusPayload } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type {
  DashboardCard,
  DashboardSnapshot
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { patchDashboardSnapshotFromAgentStatus } from '../../dashboard-popout/snapshot/dashboard-agent-status-patch'
import { agentCardDisplayedMessage } from './AgentCardLastMessages'
import { EMPTY_DASHBOARD_FILTERS, matchesDashboardCard } from './agent-board-filtering'

function baseCard(): DashboardCard {
  return {
    paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
    ptyId: null,
    agentType: 'claude',
    bucket: 'working',
    dotState: 'working',
    task: 'Check release',
    repoId: 'repo-1',
    worktreeId: 'wt-1',
    tabId: 'tab-1',
    leafId: '11111111-1111-4111-8111-111111111111',
    repoName: 'orca',
    worktreeName: 'main',
    startedAt: 1_000,
    finishedAt: null,
    stateChangedAt: 1_000,
    unseen: false
  }
}

describe('DashboardCard lastAgentMessage vs lastAgentMessagePreview', () => {
  it('keeps the full multi-line CLI-hook reply for the unclamped dialog and search while clamped cards show the plain preview', () => {
    const longMultiLineReply = [
      '## **Ready** to review',
      '',
      'First paragraph '.repeat(16).trim(),
      '',
      'Second paragraph with needle-past-two-hundred details.'
    ].join('\n')
    const normalized = normalizeAgentStatusPayload({
      state: 'done',
      prompt: 'Check release',
      lastAssistantMessage: longMultiLineReply
    })
    expect(normalized).not.toBeNull()

    const initialCard = baseCard()
    const snapshot: DashboardSnapshot = { generatedAt: 1_000, cards: [initialCard] }
    const patched = patchDashboardSnapshotFromAgentStatus(snapshot, {
      ...normalized!,
      paneKey: initialCard.paneKey,
      tabId: initialCard.tabId,
      worktreeId: initialCard.worktreeId,
      connectionId: null,
      receivedAt: 2_000,
      stateStartedAt: 2_000
    })

    const card = patched.snapshot.cards[0]
    expect(card).toBeDefined()
    expect(card?.lastAgentMessage).toBe(longMultiLineReply)
    expect(agentCardDisplayedMessage(card!, false)).toBe(longMultiLineReply)
    expect(agentCardDisplayedMessage(card!, true)).toMatch(/^Ready to review First paragraph/)
    expect(agentCardDisplayedMessage(card!, true)).not.toContain('**')
    expect(matchesDashboardCard(card!, 'needle-past-two-hundred', EMPTY_DASHBOARD_FILTERS)).toBe(
      true
    )
    expect(matchesDashboardCard(card!, 'ready to review', EMPTY_DASHBOARD_FILTERS)).toBe(true)
  })
})
