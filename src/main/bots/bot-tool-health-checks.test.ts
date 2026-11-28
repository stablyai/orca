import { describe, expect, it, vi } from 'vitest'
import {
  botToolHealthCheckKey,
  cancelBotToolHealthChecks,
  sharedBotToolHealthCheck
} from './bot-tool-health-checks'

type Problems = Record<string, never>

/** A check run that answers when told, and says whether it was stopped. */
function heldRun() {
  const answer = Promise.withResolvers<Problems>()
  const state = { runs: 0, stopped: false }
  const run = vi.fn(async (signal: AbortSignal) => {
    state.runs += 1
    signal.addEventListener('abort', () => {
      state.stopped = true
      answer.reject(signal.reason)
    })
    return await answer.promise
  })
  return { run, state, answer }
}

describe('sharedBotToolHealthCheck', () => {
  it('shares a check only among requests under the same settings, a rollback joining again', async () => {
    const a = heldRun()
    const b = heldRun()
    const old = sharedBotToolHealthCheck(
      'bot',
      botToolHealthCheckKey('codex', false, 'a'),
      'w1',
      undefined,
      a.run
    )
    const fresh = sharedBotToolHealthCheck(
      'bot',
      botToolHealthCheckKey('codex', false, 'b'),
      'w2',
      undefined,
      b.run
    )
    const rolledBack = sharedBotToolHealthCheck(
      'bot',
      botToolHealthCheckKey('codex', false, 'a'),
      'w3',
      undefined,
      a.run
    )
    expect(a.state.runs + b.state.runs).toBe(2)
    // The newer check answering first doesn't settle the older one, and each gets its own answer.
    b.answer.resolve({})
    await expect(fresh).resolves.toEqual({})
    a.answer.resolve({})
    await expect(old).resolves.toEqual({})
    await expect(rolledBack).resolves.toEqual({})
  })

  it('stops only the cancelling client’s check, leaving one under other settings running', async () => {
    const a = heldRun()
    const b = heldRun()
    const old = sharedBotToolHealthCheck(
      'bot',
      botToolHealthCheckKey('codex', false, 'a'),
      'w1',
      undefined,
      a.run
    )
    const fresh = sharedBotToolHealthCheck(
      'bot',
      botToolHealthCheckKey('codex', false, 'b'),
      'w2',
      undefined,
      b.run
    )
    cancelBotToolHealthChecks('bot', 'w1')
    await expect(old).rejects.toBeDefined()
    expect(a.state.stopped).toBe(true)
    expect(b.state.stopped).toBe(false)
    b.answer.resolve({})
    await expect(fresh).resolves.toEqual({})
  })

  it('keeps a shared check running while another client still waits on it', async () => {
    const a = heldRun()
    const key = botToolHealthCheckKey('codex', false, 'a')
    const first = sharedBotToolHealthCheck('bot', key, 'w1', undefined, a.run)
    const second = sharedBotToolHealthCheck('bot', key, 'w2', undefined, a.run)
    cancelBotToolHealthChecks('bot', 'w1')
    expect(a.state.stopped).toBe(false)
    a.answer.resolve({})
    await expect(second).resolves.toEqual({})
    await expect(first).resolves.toEqual({})
    expect(a.state.runs).toBe(1)
  })

  it('stops when the last client lets go, by cancel or by its request ending', async () => {
    const a = heldRun()
    const key = botToolHealthCheckKey('codex', true, 'a')
    const ended = new AbortController()
    const viaSignal = sharedBotToolHealthCheck('bot', key, 'w1', ended.signal, a.run)
    const viaCancel = sharedBotToolHealthCheck('bot', key, 'w2', undefined, a.run)
    cancelBotToolHealthChecks('bot', 'w2')
    expect(a.state.stopped).toBe(false)
    ended.abort()
    expect(a.state.stopped).toBe(true)
    await expect(viaSignal).rejects.toBeDefined()
    await expect(viaCancel).rejects.toBeDefined()
  })

  it('stops every check of a bot that is going', async () => {
    const a = heldRun()
    const check = sharedBotToolHealthCheck(
      'bot',
      botToolHealthCheckKey('claude', false, undefined),
      'w1',
      undefined,
      a.run
    )
    cancelBotToolHealthChecks('bot')
    expect(a.state.stopped).toBe(true)
    await expect(check).rejects.toBeDefined()
  })

  it('keeps scopes and agents apart', () => {
    expect(botToolHealthCheckKey('codex', true, 'a')).not.toBe(
      botToolHealthCheckKey('codex', false, 'a')
    )
    expect(botToolHealthCheckKey('claude', false, undefined)).not.toBe(
      botToolHealthCheckKey('codex', false, undefined)
    )
  })
})
