import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import type { AcpSessionHost } from '../acp-dialects/acp-hosted-session-dialect'
import { AcpHostedSessionRuntime } from './acp-hosted-session-runtime'

class TestHostedRuntime extends AcpHostedSessionRuntime {
  protected override sessionId(): string {
    return 'session-1'
  }
}

it('notifies shared caller binding when the authoritative session host changes or becomes unknown', async () => {
  let host: AcpSessionHost | undefined = { endpointGeneration: 1, endpointIncarnation: 'a' }
  let failHostRead = false
  const changes: (AcpSessionHost | undefined)[] = []
  const onSessionHostChanged = vi.fn(async (next: AcpSessionHost | undefined) => {
    changes.push(next)
  })
  const runtime = new TestHostedRuntime(new PassThrough(), new PassThrough(), {
    sessionHost: async () => {
      if (failHostRead) {
        throw new Error('session list unavailable')
      }
      return host
    },
    onSessionHostChanged
  })
  try {
    await runtime.readSessionHost()
    expect(changes).toEqual([{ endpointGeneration: 1, endpointIncarnation: 'a' }])
    // Same content in a new object is the same host: do not rebind.
    host = { endpointGeneration: 1, endpointIncarnation: 'a' }
    await runtime.readSessionHost()
    expect(onSessionHostChanged).toHaveBeenCalledTimes(1)
    // A new authoritative host replaces the old binding.
    host = { endpointGeneration: 2, endpointIncarnation: 'b' }
    await runtime.readSessionHost()
    expect(changes.at(-1)).toEqual({ endpointGeneration: 2, endpointIncarnation: 'b' })
    // An unnamed host invalidates the binding instead of keeping the old host.
    host = undefined
    await runtime.readSessionHost()
    expect(changes.at(-1)).toBeUndefined()
    expect(onSessionHostChanged).toHaveBeenCalledTimes(3)
    host = { endpointGeneration: 3, endpointIncarnation: 'c' }
    await runtime.readSessionHost()
    failHostRead = true
    await runtime.readSessionHost()
    expect(changes.at(-1)).toBeUndefined()
    expect(onSessionHostChanged).toHaveBeenCalledTimes(5)
  } finally {
    await runtime.close()
  }
})

it('retries a failed host binding refresh on the next read of the same host', async () => {
  const host = { endpointGeneration: 2, endpointIncarnation: 'b' }
  let bindFailures = 1
  const changes: (AcpSessionHost | undefined)[] = []
  const runtime = new TestHostedRuntime(new PassThrough(), new PassThrough(), {
    sessionHost: async () => host,
    onSessionHostChanged: async (next) => {
      changes.push(next)
      if (bindFailures > 0) {
        bindFailures -= 1
        throw new Error('host pid unavailable')
      }
    }
  })
  try {
    await expect(runtime.readSessionHost()).rejects.toThrow('host pid unavailable')
    expect(changes).toEqual([host])
    // The same host is retried because the first refresh did not bind successfully.
    await runtime.readSessionHost()
    expect(changes).toEqual([host, host])
    await runtime.readSessionHost()
    expect(changes).toEqual([host, host])
  } finally {
    await runtime.close()
  }
})

it('invalidates caller binding on a failed read even when the stored host was never known', async () => {
  const changes: (AcpSessionHost | undefined)[] = []
  const runtime = new TestHostedRuntime(new PassThrough(), new PassThrough(), {
    sessionHost: async () => {
      throw new Error('session list unavailable')
    },
    onSessionHostChanged: async (next) => {
      changes.push(next)
    }
  })
  try {
    await runtime.readSessionHost()
    await runtime.readSessionHost()
    expect(changes).toEqual([undefined, undefined])
  } finally {
    await runtime.close()
  }
})
