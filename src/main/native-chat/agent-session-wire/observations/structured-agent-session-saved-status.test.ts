import { expect, it } from 'vitest'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { structuredAgentSessionStatusSummary } from './structured-agent-session-status-summary'
import {
  savedStructuredAgentSessionStatus,
  StructuredAgentSessionSavedStatus
} from './structured-agent-session-saved-status'

function record(lastTurn: AgentSessionConversationView['lastTurn']): AgentSessionConversationView {
  const value = {
    sessionId: 'session-1',
    provider: 'codex',
    location: {
      workspaceId: 'workspace-1',
      workspaceKind: 'folder',
      executionHostId: 'local',
      wslDistro: null
    },
    options: {},
    createdAt: 100,
    lastTurn
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test only exercises saved-status fields and supplies all fields that function reads.
  return value as AgentSessionConversationView
}

it('restores a quiet turn with the prior assistant preview and quiet marker', () => {
  const summary = savedStructuredAgentSessionStatus(
    record({
      state: 'settled',
      outcome: 'success',
      at: 100,
      reply: 'Old visible reply',
      quiet: true
    }),
    undefined,
    true
  )

  expect(summary.quiet).toBe(true)
  expect(summary.lastAssistantMessage).toBe('Old visible reply')
  expect(summary.turnOutcome).toBe('success')
  expect(summary.statusStartedAt).toBe(100)
})

it('publishes the host quiet marker from the turn-end state', () => {
  const state = {
    quiet: true,
    pendingPromptIds: [],
    summary: {
      status: 'idle',
      latestPrompt: 'prompt',
      lastAssistantMessage: 'Old visible reply',
      turnOutcome: 'success',
      statusStartedAt: 200
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this fixture isolates the projected summary fields.
  const projectedState = state as never
  const summary = structuredAgentSessionStatusSummary({
    sessionId: 'session-1',
    session: {
      params: {
        location: {
          workspaceId: 'workspace-1',
          workspaceKind: 'folder',
          executionHostId: 'local',
          wslDistro: null
        },
        provider: 'codex'
      }
    },
    lastActivityAt: 200,
    record: null,
    state: projectedState,
    stopping: false,
    childWork: {},
    namingFailure: undefined,
    now: () => 200
  })

  expect(summary.quiet).toBe(true)
  expect(summary.lastAssistantMessage).toBe('Old visible reply')
})

it('keeps the prior settled clock through an open quiet follow-up and restart', async () => {
  let written: unknown
  let savedRecord = record({
    state: 'settled',
    outcome: 'success',
    at: 100,
    reply: 'Old visible reply'
  })
  const deps = {
    store: {
      getRecord: () => savedRecord,
      updateRecord: async (
        _sessionId: string,
        update: { kind: 'last-turn'; lastTurn?: AgentSessionConversationView['lastTurn'] }
      ) => {
        written = update
        savedRecord = { ...savedRecord, lastTurn: update.lastTurn }
      }
    },
    logger: { warn: () => {} }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test double implements the store/logger methods used by the observer.
  const observer = new StructuredAgentSessionSavedStatus(() => deps as never)

  observer.observe({
    ...savedStructuredAgentSessionStatus(
      record({
        state: 'settled',
        outcome: 'success',
        at: 100,
        reply: 'Old visible reply'
      }),
      undefined,
      true
    ),
    statusStartedAt: 100
  })
  await observer.drain()

  observer.observe({
    sessionId: 'session-1',
    workspaceId: 'workspace-1',
    agent: 'codex',
    status: 'working',
    latestPrompt: 'prompt',
    runtimePermission: null,
    statusStartedAt: 150,
    updatedAt: 150
  })
  await observer.drain()

  observer.observe({
    ...savedStructuredAgentSessionStatus(
      record({
        state: 'settled',
        outcome: 'success',
        at: 200,
        reply: 'Old visible reply',
        quiet: true
      }),
      undefined,
      true
    ),
    // The journal is the clock authority and has already projected the prior visible turn end.
    statusStartedAt: 100
  })
  await observer.drain()

  expect(written).toEqual({
    kind: 'last-turn',
    lastTurn: {
      state: 'settled',
      at: 100,
      outcome: 'success',
      prompt: '',
      reply: 'Old visible reply',
      quiet: true
    }
  })

  const restored = savedStructuredAgentSessionStatus(savedRecord, undefined, true)
  expect(restored.statusStartedAt).toBe(100)
  expect(restored.quiet).toBe(true)
})
