import { describe, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  CODEX_MCP_ELICITATION_METHOD,
  CODEX_USER_INPUT_METHOD,
  CodexPromptRegistry
} from './codex-prompt-registry'
import { disposeCodexServerRequest } from './codex-server-request-disposition'
import {
  codexPromptIdentity,
  codexQuestionItems,
  codexRepliedItemIds
} from './codex-structured-prompt-items'
import { answerCodexPrompt, prepareCodexPromptAnswer } from './codex-structured-prompt-replies'

describe('answering a Codex request of two questions', () => {
  const params = {
    threadId: 'thread-1',
    turnId: 'turn-1',
    itemId: 'item-1',
    questions: [
      { id: 'target', question: 'Target?', isOther: true, options: [] },
      { id: 'notes', question: 'Notes?', isOther: true, options: [] }
    ]
  }
  const items = codexQuestionItems({ threadId: 'thread-1', promptKey: 'item-1', params })
  const itemIds = items.map(({ identity }) => agentJournalItemKey(identity))

  function answering(written: boolean) {
    const registry = new CodexPromptRegistry()
    registry.register({ id: 7, method: CODEX_USER_INPUT_METHOD, params })
    for (const itemId of itemIds) {
      registry.bindJournalItemId(itemId, 'thread-1', 'item-1', 'turn-1')
    }
    const connection = { respond: vi.fn(() => written) }
    const answer = (index: number) => {
      const claim = registry.claim(itemIds[index]!, 'question')!
      const response = {
        kind: 'answers' as const,
        answers: [{ questionId: items[index]!.questionId, optionIds: [], other: 'x' }]
      }
      const prepared = prepareCodexPromptAnswer(claim.prompt, response)
      return { claim, sent: () => answerCodexPrompt(registry, connection, claim, prepared) }
    }
    return { connection, answer }
  }

  it('holds the first answer, then sends one reply that carries every question', () => {
    const { connection, answer } = answering(true)
    expect(answer(0).sent()).toBe(false)
    expect(connection.respond).not.toHaveBeenCalled()
    const last = answer(1)
    expect(last.sent()).toBe(true)
    expect(connection.respond).toHaveBeenCalledOnce()
    expect(codexRepliedItemIds(last.claim.prompt, last.claim.itemId)).toEqual(itemIds)
  })
})

describe('answering a Codex MCP form with no fields', () => {
  function openEmptyForm(id: number, meta: Record<string, unknown> | null = null) {
    const registry = new CodexPromptRegistry()
    const connection = { respond: vi.fn(() => true), respondWithError: vi.fn() }
    const disposition = disposeCodexServerRequest(registry, connection, {
      id,
      method: CODEX_MCP_ELICITATION_METHOD,
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        serverName: 'deploy',
        mode: 'form',
        message: 'Delete this release?',
        requestedSchema: { type: 'object', properties: {} },
        _meta: meta
      }
    })
    return { registry, connection, disposition }
  }

  it('registers as an approval prompt and sends accept/decline replies', () => {
    for (const [optionId, expected] of [
      ['accept', { action: 'accept', content: {}, _meta: null }],
      ['decline', { action: 'decline', content: null, _meta: null }]
    ] as const) {
      const { registry, connection, disposition } = openEmptyForm(optionId === 'accept' ? 11 : 12)
      expect(disposition.kind).toBe('prompt')
      if (disposition.kind !== 'prompt') {
        continue
      }
      const itemId = agentJournalItemKey(
        codexPromptIdentity({ threadId: 'thread-1', promptKey: disposition.prompt.promptKey })
      )
      registry.bindJournalItemId(itemId, 'thread-1', disposition.prompt.promptKey, 'turn-1')
      expect(registry.claim(itemId, 'question')).toBeNull()
      const claim = registry.claim(itemId, 'approval')
      expect(claim).not.toBeNull()
      const prepared = prepareCodexPromptAnswer(claim!.prompt, { kind: 'option', optionId })
      expect(answerCodexPrompt(registry, connection, claim!, prepared)).toBe(true)
      expect(connection.respond).toHaveBeenCalledWith(disposition.prompt.requestId, expected)
    }
  })

  it('declines a plugin install request, whose accept would claim the install ran', () => {
    const { connection, disposition } = openEmptyForm(13, {
      codex_approval_kind: 'tool_suggestion'
    })
    expect(disposition.kind).toBe('responded')
    expect(connection.respond).toHaveBeenCalledWith(13, {
      action: 'decline',
      content: null,
      _meta: null
    })
  })
})

describe('answering a Codex MCP tool approval', () => {
  function answering(persist: string[], optionId: string) {
    const registry = new CodexPromptRegistry()
    const prompt = registry.register({
      id: 9,
      method: CODEX_MCP_ELICITATION_METHOD,
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        mode: 'form',
        message: 'Allow Computer Use to use "Notes"?',
        requestedSchema: { type: 'object', properties: {} },
        _meta: { codex_approval_kind: 'mcp_tool_call', persist }
      }
    })!
    registry.bindJournalItemId('row-1', 'thread-1', prompt.codexItemId, 'turn-1')
    const claim = registry.claim('row-1', 'approval')!
    const connection = { respond: vi.fn(() => true) }
    const prepared = prepareCodexPromptAnswer(claim.prompt, { kind: 'option', optionId })
    answerCodexPrompt(registry, connection, claim, prepared)
    return connection.respond.mock.calls
  }

  it('sends a standing grant only when the request offered one', () => {
    expect(answering(['session', 'always'], 'acceptAlways')).toEqual([
      [9, { action: 'accept', content: null, _meta: { persist: 'always' } }]
    ])
    expect(() => answering(['session'], 'acceptAlways')).toThrow('did not offer acceptAlways')
  })
})
