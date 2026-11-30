import { describe, expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  isAgentSessionLastTurn,
  type AgentSessionLastTurn
} from '../../../../shared/agent-session/lifecycle/records/agent-session-last-turn'
import { BOT_CREATED_STATUS_LABEL } from '../../../../shared/bot-created-kickoff'
import { botChatRowPreview } from '../../../../shared/bots/bot-chat-preview-text'
import {
  savedStructuredAgentSessionStatus,
  StructuredAgentSessionSavedStatus
} from './structured-agent-session-saved-status'
import { structuredStatusSummariesEqual } from './structured-agent-session-status-summary-equality'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'

type SavedStatusDeps = Pick<StructuredAgentSessionHostDeps, 'store' | 'logger'>

const label = BOT_CREATED_STATUS_LABEL
const SESSION = 'session-home'

/** A record store that keeps each saved turn as JSON, the way a restart reads it back. */
function savedTurnStore() {
  const saved = new Map<string, string>()
  let writes = 0
  const read = (sessionId: string): AgentSessionLastTurn | undefined => {
    const json = saved.get(sessionId)
    const turn: unknown = json === undefined ? undefined : JSON.parse(json)
    return isAgentSessionLastTurn(turn) ? turn : undefined
  }
  const store = {
    getRecord: (sessionId: string) => ({ sessionId, lastTurn: read(sessionId) }),
    updateRecord: async (
      sessionId: string,
      command: { kind: 'last-turn'; lastTurn?: AgentSessionLastTurn }
    ) => {
      writes += 1
      if (command.lastTurn) {
        saved.set(sessionId, JSON.stringify(command.lastTurn))
      } else {
        saved.delete(sessionId)
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the observer reads only getRecord, updateRecord and warn.
  const deps = { store, logger: { warn: () => {} } } as unknown as SavedStatusDeps
  const observer = new StructuredAgentSessionSavedStatus(() => deps)
  return { observer, read, writes: () => writes }
}

function summary(fields: Partial<AgentSessionStatusSummary>): AgentSessionStatusSummary {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the observer and equality read only these fields.
  return {
    sessionId: SESSION,
    workspaceId: 'folder:home',
    agent: 'claude',
    status: 'working',
    statusStartedAt: 100,
    latestPrompt: label,
    ...fields
  } as AgentSessionStatusSummary
}

/** The replaced Home's row preview as the chat tree builds it from the saved turn. */
function replacedHomePreview(turn: AgentSessionLastTurn | undefined): string {
  return botChatRowPreview({
    home: false,
    lastAsked: turn?.prompt ?? null,
    lastSaid: turn?.reply ?? null,
    lastAskedKickoff: turn?.promptOrigin === 'bot-created'
  })
}

describe('saved kickoff provenance', () => {
  it('saves the kickoff mark and drops its label from the replaced Home after a reload', async () => {
    const { observer, read } = savedTurnStore()
    observer.observe(summary({ latestPromptOrigin: 'bot-created' }))
    await observer.drain()
    expect(read(SESSION)?.promptOrigin).toBe('bot-created')
    expect(replacedHomePreview(read(SESSION))).toBe('')
    const reloaded = savedStructuredAgentSessionStatus(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the summary reads only these record fields, the rest optionally.
      {
        sessionId: SESSION,
        location: { workspaceId: 'folder:home' },
        provider: 'claude',
        lastTurn: read(SESSION)
      } as unknown as AgentSessionConversationView
    )
    expect(reloaded.latestPromptOrigin).toBe('bot-created')
  })

  it('clears the mark when a person sends the same words into the same open turn', async () => {
    const { observer, read } = savedTurnStore()
    observer.observe(summary({ latestPromptOrigin: 'bot-created' }))
    await observer.drain()
    observer.observe(summary({}))
    await observer.drain()
    expect(read(SESSION)).toEqual({ state: 'open', at: 100, prompt: label })
    expect(replacedHomePreview(read(SESSION))).toBe(label)
  })

  it('does not save again for a streamed reply alone', async () => {
    const { observer, writes } = savedTurnStore()
    observer.observe(summary({ latestPromptOrigin: 'bot-created' }))
    await observer.drain()
    observer.observe(
      summary({ latestPromptOrigin: 'bot-created', lastAssistantMessage: 'Hello, I am' })
    )
    await observer.drain()
    expect(writes()).toBe(1)
  })

  it('publishes again when only the mark changes', () => {
    const kickoff = summary({ latestPromptOrigin: 'bot-created' })
    expect(structuredStatusSummariesEqual(kickoff, summary({}))).toBe(false)
    expect(structuredStatusSummariesEqual(kickoff, { ...kickoff })).toBe(true)
  })
})
