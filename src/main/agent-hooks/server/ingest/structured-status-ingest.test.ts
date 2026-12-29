import { expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { AgentStatusStructuredSessionSubject } from '#shared/agent-status/contracts/agent-status-subject'
import { CanonicalStatusRows } from '../rows/canonical-status-rows'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import { StatusSubscribers } from '../rows/status-subscribers'
import { StructuredStatusIngest } from './structured-status-ingest'

const subject: AgentStatusStructuredSessionSubject = {
  kind: 'structured-session',
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'workspace-1',
  workspaceKind: 'folder',
  sessionId: 'session-1'
}

const summary = (overrides: Partial<AgentSessionStatusSummary>): AgentSessionStatusSummary => ({
  sessionId: 'session-1',
  workspaceId: 'workspace-1',
  agent: 'codex',
  status: 'idle',
  latestPrompt: 'prompt',
  runtimePermission: null,
  updatedAt: 100,
  ...overrides
})

it('preserves the prior turn clock and quiet marker across a quiet follow-up', () => {
  const published: EnrichedAgentHookEventPayload[] = []
  const ingest = new StructuredStatusIngest({
    rows: { has: () => false },
    canonicalStatus: new CanonicalStatusRows(),
    commits: { commit: () => true },
    publisher: {
      publish: (row) => {
        published.push(row)
      }
    },
    subscribers: new StatusSubscribers()
  })

  ingest.ingest(
    summary({
      status: 'idle',
      turnOutcome: 'success',
      statusStartedAt: 100,
      updatedAt: 100,
      lastAssistantMessage: 'Old visible reply'
    }),
    subject
  )
  ingest.ingest(
    summary({
      status: 'working',
      statusStartedAt: 150,
      updatedAt: 150
    }),
    subject
  )
  ingest.ingest(
    summary({
      status: 'idle',
      turnOutcome: 'success',
      quiet: true,
      statusStartedAt: 100,
      updatedAt: 200,
      lastAssistantMessage: 'Old visible reply'
    }),
    subject
  )

  const latest = published.at(-1)
  expect(latest?.stateStartedAt).toBe(100)
  expect(latest?.payload.state).toBe('done')
  expect(latest?.payload.quiet).toBe(true)
  expect(latest?.payload.lastAssistantMessage).toBe('Old visible reply')
})
