import { describe, expect, it } from 'vitest'
import { codexForkRequest } from './codex-fork-request'

const base = {
  threadId: 'thread-1',
  lastTurnId: 'turn-2',
  cwd: '/repo',
  selectedModel: 'gpt-6.3-astra',
  sourceThread: { modelProvider: 'openai' }
}

describe('codexForkRequest', () => {
  it('keeps the server default when ephemeral is unspecified', () => {
    const request = codexForkRequest(base)
    expect('ephemeral' in request).toBe(false)
    expect(request).toEqual({
      threadId: 'thread-1',
      lastTurnId: 'turn-2',
      excludeTurns: true,
      cwd: '/repo',
      threadSource: 'user',
      model: 'gpt-6.3-astra',
      modelProvider: 'openai'
    })
  })

  it('sends ephemeral: true when asked for an in-memory fork', () => {
    expect(codexForkRequest({ ...base, ephemeral: true }).ephemeral).toBe(true)
  })

  it('sends ephemeral: false when explicitly disabled', () => {
    expect(codexForkRequest({ ...base, ephemeral: false }).ephemeral).toBe(false)
  })

  it('preserves the beforeTurnId boundary and the other copy fields', () => {
    const request = codexForkRequest({
      ...base,
      lastTurnId: undefined,
      beforeTurnId: 'turn-1',
      ephemeral: true
    })
    expect(request).toEqual({
      threadId: 'thread-1',
      beforeTurnId: 'turn-1',
      excludeTurns: true,
      cwd: '/repo',
      threadSource: 'user',
      model: 'gpt-6.3-astra',
      modelProvider: 'openai',
      ephemeral: true
    })
  })
})
