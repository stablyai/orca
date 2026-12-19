import { expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { botHomeFeedAgentStatusEntries } from './bot-feed-home-status-projection'

it('includes live group-room member sessions in a bot home’s status feed entries', () => {
  const homeWorkspaceId = 'folder:bot-home-1'
  const summary: AgentSessionStatusSummary = {
    sessionId: 'bot-group-member-a-main',
    workspaceId: homeWorkspaceId,
    agent: 'claude',
    status: 'working',
    latestPrompt: '',
    updatedAt: 1_000,
    hostExecutionOwned: true
  }

  const entries = botHomeFeedAgentStatusEntries(
    new Map([[summary.sessionId, summary]]),
    homeWorkspaceId
  )

  expect(entries).toHaveLength(1)
  expect(entries[0]?.paneKey).toBe(chatPaneKey('bot-group-member-a-main'))
})
