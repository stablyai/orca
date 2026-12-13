import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallerOwnedSignInChannel } from './caller-owned-sign-in-contract'
import { CallerOwnedSignInFlows } from './caller-owned-sign-in-flows'
import { HostCopyError } from '../../shared/host-copy/host-copy-error'

type Prompt = { url: string }

function flowsWithDeadline(
  run: (channel: CallerOwnedSignInChannel<Prompt, string>) => Promise<object>
): CallerOwnedSignInFlows<'claude', Prompt, string, object> {
  return new CallerOwnedSignInFlows<'claude', Prompt, string, object>(
    (_provider, channel) => run(channel),
    {
      acceptsPrompt: () => true,
      acceptsCode: () => true,
      describeFailure: (error) => ({ error }),
      busyMessage: 'busy',
      ownerSilenceMs: 10_000_000,
      promptDeadlineMs: 60_000
    }
  )
}

// Aborted like a real login: the run rejects once the flow ends it.
function runUntilAborted(channel: CallerOwnedSignInChannel<Prompt, string>): Promise<object> {
  return new Promise((_, reject) =>
    channel.signal.addEventListener('abort', () => reject(new Error('cancelled')))
  )
}

describe('CallerOwnedSignInFlows prompt deadline', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('fails a login that never publishes a prompt, with a code clients can name', async () => {
    const flows = flowsWithDeadline(runUntilAborted)
    const started = flows.start('owner', 'claude')
    await vi.advanceTimersByTimeAsync(60_000)
    const status = await flows.wait('owner', started.flowId, 0)
    expect(status.phase).toBe('failed')
    expect(status.errorCode).toBe('noPrompt')
  })

  it('leaves a login that prompted in time waiting for the code', async () => {
    const flows = flowsWithDeadline((channel) => {
      channel.onPrompt({ url: 'https://claude.ai/oauth/authorize?x' })
      return runUntilAborted(channel)
    })
    const started = flows.start('owner', 'claude')
    await vi.advanceTimersByTimeAsync(120_000)
    const status = await flows.wait('owner', started.flowId, 0)
    expect(status.phase).toBe('waiting')
  })
})

describe('CallerOwnedSignInFlows owner take-over', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function flowsWithTakeOver(): CallerOwnedSignInFlows<'claude', Prompt, string, object, string> {
    return new CallerOwnedSignInFlows<'claude', Prompt, string, object, string>(
      (_provider, channel) => runUntilAborted(channel),
      {
        acceptsPrompt: () => true,
        acceptsCode: () => true,
        describeFailure: (error) => ({ error }),
        busyMessage: 'busy',
        startKey: (accountId) => accountId,
        ownerSilenceMs: 600_000,
        ownerTakesOverAfterMs: 60_000
      }
    )
  }

  it('lets an owner that stopped asking replace its own flow, but never another owner or a live one', async () => {
    const flows = flowsWithTakeOver()
    const lost = flows.start('phone', 'claude', 'account-a')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(() => flows.start('phone', 'claude', 'account-b')).toThrow('busy')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(() => flows.start('desktop', 'claude', 'account-b')).toThrow('busy')

    const replacement = flows.start('phone', 'claude', 'account-b')
    expect(replacement.flowId).not.toBe(lost.flowId)
    await vi.advanceTimersByTimeAsync(0)
    expect(flows.activeFlow()).toEqual({ owner: 'phone', flowId: replacement.flowId })
  })
})

describe('CallerOwnedSignInFlows host copy failures', () => {
  async function failedWith(
    thrown: Error,
    describeFailure: (message: string) => { error: string; errorCode?: string }
  ) {
    const flows = new CallerOwnedSignInFlows<'claude', Prompt, string, object>(
      () => Promise.reject(thrown),
      { acceptsPrompt: () => true, acceptsCode: () => true, describeFailure, busyMessage: 'busy' }
    )
    const started = flows.start('owner', 'claude')
    await vi.waitFor(() => expect(flows.activeFlow()).toBeNull())
    return flows.wait('owner', started.flowId, 0)
  }
  const coded = () => new HostCopyError('skillSourceRepo', { name: 'orca' })

  it("sends Orca's own copy with its code and params when the policy passes it through", async () => {
    const status = await failedWith(coded(), (error) => ({ error }))
    expect(status).toMatchObject({
      phase: 'failed',
      error: 'Repo orca',
      errorCode: 'skillSourceRepo',
      errorParams: { name: 'orca' }
    })
  })

  it('drops the code when the policy cuts or rewords the message, or codes it itself', async () => {
    const cut = await failedWith(coded(), (error) => ({ error: error.slice(0, 6) }))
    expect(cut.error).toBe('Repo o')
    expect(cut).not.toHaveProperty('errorCode')
    expect(cut).not.toHaveProperty('errorParams')
    const own = await failedWith(coded(), () => ({ error: 'Stopped', errorCode: 'superseded' }))
    expect(own).toMatchObject({ error: 'Stopped', errorCode: 'superseded' })
    expect(own).not.toHaveProperty('errorParams')
    const plain = await failedWith(new Error('Repo orca'), (error) => ({ error }))
    expect(plain).not.toHaveProperty('errorCode')
  })
})
