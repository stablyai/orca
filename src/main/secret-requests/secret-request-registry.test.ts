import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SECRET_REQUEST_UNATTENDED_MS, SecretRequestRegistry } from './secret-request-registry'

const target = { scope: 'project', projectId: 'acme-web', keptIn: 'acme-web' } as const
const noVerify = { matches: async () => false, seal: async () => {} }

describe('SecretRequestRegistry', () => {
  it('keeps one answer from the desktop and the phone, and a cancel during delivery still delivers', async () => {
    let finish: (file: string) => void = () => {}
    const deliver = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)))
    const registry = new SecretRequestRegistry(deliver, noVerify)
    const { requestId, claim } = registry.create({
      name: 'NPM_TOKEN',
      why: 'Publish acme-web',
      target,
      ttlMs: 60_000,
      requester: 'wt-1'
    })
    const waiting = registry.wait(requestId, claim, 60_000)

    const first = registry.respond(requestId, { decision: 'provide', value: 'tok-desktop' })
    await expect(
      registry.respond(requestId, { decision: 'provide', value: 'tok-phone' })
    ).rejects.toThrow('secret_request_closed')
    registry.cancel(requestId, claim)
    finish('/private/sr-file')

    await expect(first).resolves.toBe('provided')
    await expect(waiting).resolves.toEqual({ state: 'provided', file: '/private/sr-file' })
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('refuses a wait without the claim it gave the requester', async () => {
    const registry = new SecretRequestRegistry(async () => '/private/sr-file', noVerify)
    const { requestId } = registry.create({
      name: 'DEPLOY_KEY',
      why: 'Deploy to ci-pool',
      target: { scope: 'once' },
      ttlMs: 60_000,
      requester: 'wt-1'
    })

    await expect(registry.wait(requestId, 'not-the-claim', 1_000)).rejects.toThrow(
      'secret_request_not_found'
    )
  })

  it('keeps a verify card open after a wrong answer and ends mismatched after the third', async () => {
    const registry = new SecretRequestRegistry(async () => '/private/sr-file', {
      matches: async (_name, answer) => answer === 'right-passphrase',
      seal: async () => {}
    })
    const ask = () =>
      registry.create({
        name: 'BACKUP_PASSPHRASE',
        why: 'Check you know it',
        target: { scope: 'verify' },
        ttlMs: 60_000,
        requester: 'wt-1'
      })
    const first = ask()
    await expect(
      registry.respond(first.requestId, { decision: 'provide', value: 'nope' })
    ).resolves.toBe('retry')
    expect(registry.list()[0]?.verify).toEqual({ triesLeft: 2 })
    await registry.respond(first.requestId, { decision: 'provide', value: 'nope' })
    await expect(
      registry.respond(first.requestId, { decision: 'provide', value: 'right-passphrase' })
    ).resolves.toBe('matched')
    await expect(registry.wait(first.requestId, first.claim, 1_000)).resolves.toEqual({
      state: 'matched',
      tries: 3
    })

    const second = ask()
    for (const value of ['a', 'b', 'c']) {
      await registry.respond(second.requestId, { decision: 'provide', value })
    }
    await expect(registry.wait(second.requestId, second.claim, 1_000)).resolves.toEqual({
      state: 'mismatched',
      tries: 3
    })
    expect(registry.list()).toEqual([])
  })

  it('counts a wrong answer the requester cancelled mid-check toward the limit', async () => {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    let answer: (matched: boolean) => void = () => {}
    const registry = new SecretRequestRegistry(async () => '/private/sr-file', {
      matches: () => new Promise<boolean>((resolve) => (answer = resolve)),
      seal: async () => {}
    })
    const ask = () =>
      registry.create({
        name: 'BACKUP_PASSPHRASE',
        why: 'Check you know it',
        target: { scope: 'verify' },
        ttlMs: 60_000,
        requester: 'wt-1'
      })
    for (let round = 0; round < 6; round += 1) {
      const { requestId, claim } = ask()
      const checking = registry.respond(requestId, { decision: 'provide', value: 'guess' })
      registry.cancel(requestId, claim)
      // Reopening while the cancelled comparison runs, even after its settled entry is forgotten,
      // would admit answers past the limit.
      vi.advanceTimersByTime(2 * 60_000 + 1)
      expect(ask).toThrow('secret_verify_open')
      answer(false)
      await checking
    }

    expect(ask).toThrow('secret_verify_rate_limited')
  })

  it('withdraws a request whose requester is gone, so a late answer is never delivered', async () => {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const deliver = vi.fn(async () => '/private/sr-file')
    const registry = new SecretRequestRegistry(deliver, noVerify)
    const ask = () =>
      registry.create({
        name: 'DEPLOY_KEY',
        why: 'Deploy to ci-pool',
        target: { scope: 'once' },
        ttlMs: 30 * 60_000,
        requester: 'wt-1'
      })

    const dropped = ask()
    const connection = new AbortController()
    const waiting = registry.wait(dropped.requestId, dropped.claim, 60_000, connection.signal)
    connection.abort()
    await expect(waiting).resolves.toEqual({ state: 'pending' })

    // Killed between waits: no connection drops, it just never waits again.
    const silent = ask()
    const sliceEnded = registry.wait(silent.requestId, silent.claim, 1_000)
    vi.advanceTimersByTime(1_000)
    await expect(sliceEnded).resolves.toEqual({ state: 'pending' })
    vi.advanceTimersByTime(SECRET_REQUEST_UNATTENDED_MS)

    // Gone before its wait began: the signal is already aborted, so no 'abort' event comes.
    const early = ask()
    void registry.wait(early.requestId, early.claim, 60_000, AbortSignal.abort())
    vi.advanceTimersByTime(0)

    for (const { requestId } of [dropped, silent, early]) {
      await expect(
        registry.respond(requestId, { decision: 'provide', value: 'late-key' })
      ).rejects.toThrow('secret_request_closed')
    }
    expect(registry.list()).toEqual([])
    expect(deliver).not.toHaveBeenCalled()
  })

  it('closes a request whose requester left during a delivery that then fails', async () => {
    let fail: (error: Error) => void = () => {}
    const deliver = vi
      .fn(async () => '/private/sr-file')
      .mockImplementationOnce(() => new Promise<string>((_, reject) => (fail = reject)))
    const registry = new SecretRequestRegistry(deliver, noVerify)
    const { requestId, claim } = registry.create({
      name: 'DEPLOY_KEY',
      why: 'Deploy to ci-pool',
      target: { scope: 'once' },
      ttlMs: 30 * 60_000,
      requester: 'wt-1'
    })
    const connection = new AbortController()
    const waiting = registry.wait(requestId, claim, 60_000, connection.signal)
    const first = registry.respond(requestId, { decision: 'provide', value: 'key-1' })
    connection.abort()
    // Fails in the same macrotask as the abort, before any timer could record the departure.
    fail(new Error('disk full'))
    await expect(waiting).resolves.toEqual({ state: 'pending' })
    await expect(first).rejects.toThrow('disk full')

    await expect(
      registry.respond(requestId, { decision: 'provide', value: 'key-2' })
    ).rejects.toThrow('secret_request_closed')
    expect(deliver).toHaveBeenCalledTimes(1)
  })
})
