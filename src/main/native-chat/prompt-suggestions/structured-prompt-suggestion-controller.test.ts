import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionPromptSuggestion } from '#shared/agent-session/agent-session-wire'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  isEligibleSidecarSuggestionTurn,
  isHumanPromptMessage
} from '#shared/native-chat/prompt-suggestions/prompt-suggestion-eligibility'
import type { JournalWriterCommit } from '../agent-session-journal/writing/journal-writer-changes'
import type { AgentSessionJournal } from '../agent-session-journal/store/journal-store'
import { StructuredPromptSuggestionController } from './structured-prompt-suggestion-controller'

const { runSidecarPromptSuggestion } = vi.hoisted(() => ({ runSidecarPromptSuggestion: vi.fn() }))
vi.mock('./prompt-suggestion-sidecar-runner', () => ({ runSidecarPromptSuggestion }))

const SESSION = 'session-1'

function userMessage(fromAgent: boolean): Extract<AgentJournalItemBody, { kind: 'message' }> {
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Please fix the build' }],
    ...(fromAgent ? { from: { kind: 'agent' as const, senders: [], orchestration: null } } : {})
  }
}

const ASSISTANT_MESSAGE: AgentJournalItemBody = {
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text: 'Fixed the build.' }]
}

function makeJournal(user: AgentJournalItemBody): AgentSessionJournal {
  const items: AgentJournalRenderItem[] = [
    { itemId: 'user-1', revision: 1, sequence: 1, observedAt: 1000, body: user },
    { itemId: 'assistant-1', revision: 1, sequence: 2, observedAt: 1001, body: ASSISTANT_MESSAGE }
  ]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controller only reads the status, running-turn, item and context methods
  return {
    reads: {
      statusState: async () => ({ pendingPromptIds: [] }),
      runningTurn: async () => null,
      itemBody: async () => user,
      continuationContext: async () => ({ items }),
      threadGoalSource: async () => null
    }
  } as unknown as AgentSessionJournal
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: observeCommit reads only publication.items
const COMPLETED_TURN = {
  publication: {
    items: [
      {
        itemId: 'turn-item-1',
        body: { kind: 'turn', turnId: 'turn-1', state: 'completed', userItemId: 'user-1' }
      }
    ]
  }
} as unknown as JournalWriterCommit

function recordFor(provider: string): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controller reads only provider and location
  return {
    sessionId: SESSION,
    provider,
    location: { workspaceId: 'workspace-1' }
  } as unknown as AgentSessionRecord
}

function setUp(options: {
  provider: string
  native?: boolean
  fallback?: boolean
  showsSuggestions?: boolean
  fromAgent?: boolean
}) {
  const published: {
    sessionId: string
    suggestion: AgentSessionPromptSuggestion | null
  }[] = []
  const settings = {
    nativeChatPromptSuggestions: options.showsSuggestions !== false,
    nativeChatPromptSuggestionPredictor: { mode: 'auto' as const }
  }
  const record = recordFor(options.provider)
  const controller = new StructuredPromptSuggestionController({
    isEnabled: () => options.fallback === true,
    getSettings: () => settings,
    getRecord: (id) => (id === SESSION ? record : null),
    resolveWorkspacePath: async () => '/workspace',
    hasChildWorkOpen: () => false,
    nativePromptSuggestions: (id) =>
      id === SESSION && options.native !== undefined ? options.native : undefined,
    publishPromptSuggestion: (sessionId, suggestion) => {
      published.push({ sessionId, suggestion })
    },
    maxConcurrent: 1
  })
  return {
    controller,
    published,
    journal: makeJournal(userMessage(options.fromAgent === true))
  }
}

describe('StructuredPromptSuggestionController native fallback', () => {
  beforeEach(() => {
    runSidecarPromptSuggestion.mockReset()
    runSidecarPromptSuggestion.mockResolvedValue('Run the tests next')
  })

  it('samples a Claude chat that started without native suggestions only after a reader opens it', async () => {
    const { controller, published, journal } = setUp({
      provider: 'claude',
      native: false,
      showsSuggestions: true,
      fromAgent: true
    })

    controller.observeCommit(SESSION, journal, COMPLETED_TURN)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(runSidecarPromptSuggestion).not.toHaveBeenCalled()
    expect(published).toEqual([])

    controller.interestChanged(SESSION, true)
    await vi.waitFor(() => {
      expect(published).toEqual([
        {
          sessionId: SESSION,
          suggestion: { id: 'sidecar:turn-1', text: 'Run the tests next' }
        }
      ])
    })
    expect(runSidecarPromptSuggestion).toHaveBeenCalledTimes(1)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mock returns objects built by this test
    const input = runSidecarPromptSuggestion.mock.calls[0]?.[0] as {
      conversationStateXml: string
      lastUserPrompt: string
    }
    expect(input.lastUserPrompt).toBe('Please fix the build')
    expect(input.conversationStateXml).toContain('Please fix the build')
  })

  it('leaves Claude chats on their native suggestions when native suggestions started on or are unknown', async () => {
    for (const native of [true, undefined]) {
      runSidecarPromptSuggestion.mockClear()
      const { controller, published, journal } = setUp({
        provider: 'claude',
        ...(native === undefined ? {} : { native }),
        showsSuggestions: true
      })
      controller.observeCommit(SESSION, journal, COMPLETED_TURN)
      controller.interestChanged(SESSION, true)
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(runSidecarPromptSuggestion).not.toHaveBeenCalled()
      expect(published).toEqual([])
    }
  })

  it('does not sample a fallback chat when Suggested prompts is off', async () => {
    const { controller, published, journal } = setUp({
      provider: 'claude',
      native: false,
      showsSuggestions: false
    })
    controller.observeCommit(SESSION, journal, COMPLETED_TURN)
    controller.interestChanged(SESSION, true)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(runSidecarPromptSuggestion).not.toHaveBeenCalled()
    expect(published).toEqual([])
  })

  it('keeps ACP providers behind the opt-in fallback setting', async () => {
    const disabled = setUp({
      provider: 'antigravity',
      fallback: false,
      fromAgent: false
    })
    disabled.controller.observeCommit(SESSION, disabled.journal, COMPLETED_TURN)
    disabled.controller.interestChanged(SESSION, true)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(runSidecarPromptSuggestion).not.toHaveBeenCalled()

    const enabled = setUp({
      provider: 'antigravity',
      fallback: true,
      fromAgent: false
    })
    enabled.controller.observeCommit(SESSION, enabled.journal, COMPLETED_TURN)
    enabled.controller.interestChanged(SESSION, true)
    await vi.waitFor(() => {
      expect(enabled.published).toEqual([
        {
          sessionId: SESSION,
          suggestion: { id: 'sidecar:turn-1', text: 'Run the tests next' }
        }
      ])
    })
  })
})

describe('agent-authored turns in prompt suggestion context', () => {
  const message = userMessage(true)

  it('allows another agent’s message only for a native-fallback chat', () => {
    expect(isHumanPromptMessage(message)).toBe(false)
    expect(isHumanPromptMessage(message, true)).toBe(true)
    expect(
      isEligibleSidecarSuggestionTurn({
        provider: 'claude',
        turn: { turnId: 'turn-1', state: 'completed' },
        userMessage: message,
        hasPendingInteraction: false,
        hasRunningBackgroundWork: false,
        fallbackForNative: true
      })
    ).toBe(true)
    expect(
      isEligibleSidecarSuggestionTurn({
        provider: 'claude',
        turn: { turnId: 'turn-1', state: 'completed' },
        userMessage: message,
        hasPendingInteraction: false,
        hasRunningBackgroundWork: false
      })
    ).toBe(false)
  })
})
