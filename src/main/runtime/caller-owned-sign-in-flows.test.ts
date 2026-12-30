import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HostAccountSignInQueue,
  HostAccountSignInRun,
  type HostAccountSignInTransport
} from '#shared/agent-accounts/host-account-sign-in-run'
import type {
  HostAccountSignInPrompt,
  HostAccountSignInProvider
} from '#shared/agent-accounts/host-account-sign-in-types'
import type { CallerOwnedSignInStatus } from './caller-owned-sign-in-contract'
import { CallerOwnedSignInFlows } from './caller-owned-sign-in-flows'

type Prompt = { url: string }

// Aborted like a real login: the run rejects once the flow ends it.
function runUntilAborted(channel: { signal: AbortSignal }): Promise<object> {
  return new Promise((_, reject) =>
    channel.signal.addEventListener('abort', () => reject(new Error('cancelled')))
  )
}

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

describe('a phone sign-in started right after a cancelled one', () => {
  type Status = CallerOwnedSignInStatus<HostAccountSignInProvider, HostAccountSignInPrompt, object>

  // Race: attempt 1's late cancel used to land on the host flow attempt 2 had joined.
  it('starts a fresh sign-in when the previous attempt was cancelled before its start reply arrived', async () => {
    let logins = 0
    const flows = new CallerOwnedSignInFlows<
      HostAccountSignInProvider,
      HostAccountSignInPrompt,
      string,
      object,
      string
    >(
      (_provider, channel) => {
        logins += 1
        channel.onPrompt({ url: `https://login.test/${logins}`, userCode: null, needsCode: true })
        return runUntilAborted(channel)
      },
      {
        acceptsPrompt: () => true,
        acceptsCode: () => true,
        describeFailure: (error) => ({ error }),
        busyMessage: 'busy',
        startKey: (accountId) => accountId
      }
    )
    const firstReply = Promise.withResolvers<void>()
    let hostStarts = 0
    const transport: HostAccountSignInTransport<Status> = {
      start: async ({ provider, accountId }) => {
        hostStarts += 1
        const status = flows.start('phone', provider, accountId)
        if (hostStarts === 1) {
          await firstReply.promise
        }
        return status
      },
      wait: ({ flowId, afterRevision }) => flows.wait('phone', flowId, afterRevision),
      submitCode: async ({ flowId, code }) => flows.submitCode('phone', flowId, code),
      cancel: ({ flowId }) => flows.cancel('phone', flowId),
      isLostAnswer: () => false,
      failureText: (status) => status.error ?? 'failed',
      cancelledText: 'sign-in cancelled'
    }
    const queue = new HostAccountSignInQueue()
    const first = new HostAccountSignInRun('claude', undefined, transport, () => {})
    const firstDone = queue.start(first)
    const flowA = flows.activeFlow()?.flowId
    expect(flowA).toBeDefined()
    await first.cancel()

    const secondWaiting = Promise.withResolvers<void>()
    const second = new HostAccountSignInRun<Status>('claude', undefined, transport, () => {
      if (second.status?.phase === 'waiting') {
        secondWaiting.resolve()
      }
    })
    const secondDone = queue.start(second)
    firstReply.resolve()

    await expect(firstDone).rejects.toThrow('sign-in cancelled')
    await secondWaiting.promise
    expect(second.status?.phase).toBe('waiting')
    expect(second.status?.flowId).not.toBe(flowA)
    expect(second.cancelRequested).toBe(false)
    expect(flows.activeFlow()?.flowId).toBe(second.status?.flowId)

    await second.cancel()
    await expect(secondDone).rejects.toThrow('sign-in cancelled')
  })
})
