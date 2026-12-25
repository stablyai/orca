import { describe, expect, it, vi } from 'vitest'
import { noteCodexAnswerWriting } from './codex-answer-writing'

/** Notes provider events in order; `note` answers whether other agents' mail now waits. */
function codexTurn() {
  const publish = vi.fn()
  const session: Parameters<typeof noteCodexAnswerWriting>[0] = {
    threadId: 'main',
    events: { publish }
  }
  const note = (method: string, item?: Record<string, unknown>, threadId = 'main') => {
    const params = { threadId, turnId: 't1', ...(item ? { item: { id: 'i1', ...item } } : {}) }
    noteCodexAnswerWriting(session, {
      type: 'notification',
      sessionId: 's1',
      threadId,
      method,
      params
    })
    return session.writingAnswer ?? false
  }
  return { note, publish }
}

const ANSWER = { type: 'agentMessage', text: '' }

describe('whether Codex is writing its answer', () => {
  it('holds from the first answer item until the next step, then wakes the queue once', () => {
    const { note, publish } = codexTurn()
    expect(note('turn/started')).toBe(false)
    expect(note('item/started', ANSWER)).toBe(true)
    expect(note('item/completed', ANSWER)).toBe(true)
    expect(publish).not.toHaveBeenCalled()
    expect(note('item/started', { type: 'commandExecution' })).toBe(false)
    expect(note('item/started', { type: 'reasoning' })).toBe(false)
    expect(publish.mock.calls).toEqual([[{ queueOnly: true }]])
  })

  it('lets mail in after finished commentary, and holds again for the answer', () => {
    const { note, publish } = codexTurn()
    const commentary = { ...ANSWER, phase: 'commentary' }
    const finalAnswer = { ...ANSWER, phase: 'final_answer' }
    expect(note('item/started', commentary)).toBe(true)
    expect(note('item/completed', commentary)).toBe(false)
    expect(publish.mock.calls).toEqual([[{ queueOnly: true }]])
    expect(note('item/started', commentary)).toBe(true)
    expect(note('item/started', finalAnswer)).toBe(true)
    expect(note('item/completed', finalAnswer)).toBe(true)
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('holds until the ended turn is recorded, and starts the next turn open', () => {
    const { note, publish } = codexTurn()
    note('item/started', { type: 'plan', text: '' })
    expect(note('turn/completed')).toBe(true)
    expect(note('turn/started')).toBe(false)
    expect(publish).not.toHaveBeenCalled()
  })

  it.each([
    ['an async delivery', { ...ANSWER, delivery: 'async' }, 'main'],
    ["a subagent's answer", ANSWER, 'child']
  ])('does not hold mail for %s while a tool runs', (_name, item, threadId) => {
    const { note } = codexTurn()
    note('item/started', { type: 'commandExecution' })
    expect(note('item/started', item, threadId)).toBe(false)
  })

  it.each([
    ["a person's steer", { type: 'userMessage' }, 'main'],
    ['subagent activity', { type: 'subAgentActivity' }, 'main'],
    ["a subagent's tool", { type: 'commandExecution' }, 'child']
  ])('keeps holding through %s', (_name, item, threadId) => {
    const { note } = codexTurn()
    note('item/started', ANSWER)
    expect(note('item/started', item, threadId)).toBe(true)
  })
})
