// @vitest-environment happy-dom
// Perf contract (PR #52724 / waived #52768 finding): host-outage tracking must subscribe
// once per remote host, not once per mounted remote chat (N vs 10N chats on the same host).

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { NativeChatHostOutageOwner } from './native-chat-host-outage-owner'

const activeSubscriptions = new Map<string, number>()
let totalSubscribeCalls = 0

vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  subscribeRuntimeHostConnectionState: (environmentId: string) => {
    totalSubscribeCalls += 1
    activeSubscriptions.set(environmentId, (activeSubscriptions.get(environmentId) ?? 0) + 1)
    return () => {
      const next = (activeSubscriptions.get(environmentId) ?? 1) - 1
      if (next <= 0) {
        activeSubscriptions.delete(environmentId)
      } else {
        activeSubscriptions.set(environmentId, next)
      }
    }
  }
}))

describe('native-chat host-outage tracking perf contract', () => {
  afterEach(() => {
    cleanup()
    activeSubscriptions.clear()
    totalSubscribeCalls = 0
  })

  it.each([5, 50])(
    'keeps exactly one host connection subscription across %i mounted chats on one host',
    (chatCount) => {
      const { unmount } = render(
        <>
          {Array.from({ length: chatCount }, (_, index) => (
            <NativeChatHostOutageOwner
              key={index}
              target={{ kind: 'environment', environmentId: 'env-shared' }}
            >
              <div />
            </NativeChatHostOutageOwner>
          ))}
        </>
      )
      expect(totalSubscribeCalls).toBe(1)
      expect(activeSubscriptions.get('env-shared')).toBe(1)

      unmount()
      expect(activeSubscriptions.size).toBe(0)
    }
  )

  it('scales subscriptions by distinct hosts rather than mounted chats', () => {
    const hosts = ['env-a', 'env-b', 'env-c']
    const { unmount } = render(
      <>
        {hosts.flatMap((environmentId) =>
          Array.from({ length: 10 }, (_, index) => (
            <NativeChatHostOutageOwner
              key={`${environmentId}-${index}`}
              target={{ kind: 'environment', environmentId }}
            >
              <div />
            </NativeChatHostOutageOwner>
          ))
        )}
      </>
    )
    expect(totalSubscribeCalls).toBe(3)
    expect(activeSubscriptions.size).toBe(3)

    unmount()
    expect(activeSubscriptions.size).toBe(0)
  })
})
