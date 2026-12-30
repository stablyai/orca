import { describe, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  CODEX_MCP_ELICITATION_METHOD,
  CODEX_USER_INPUT_METHOD,
  CodexPromptRegistry
} from './codex-prompt-registry'
import { codexQuestionItems, codexRepliedItemIds } from './codex-structured-prompt-items'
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
