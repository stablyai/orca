import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearRuntimeCompatibilityCache } from '../rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '../rpc/testing/runtime-compatibility-test-fixture'
import { readMcpServerProblems } from './mcp-servers-client'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('readMcpServerProblems on this computer', () => {
  it('rides its own subscription, which closes when the caller lets go', async () => {
    const opened: { method: string; params?: unknown }[] = []
    const unsubscribe = vi.fn()
    const call = vi.fn()
    vi.stubGlobal('window', {
      api: {
        runtime: {
          call,
          subscribe: async (request: { method: string; params?: unknown }) => {
            opened.push(request)
            return { unsubscribe }
          }
        }
      }
    })
    const controller = new AbortController()
    const read = readMcpServerProblems({ kind: 'local' }, { ids: ['a'], signal: controller.signal })
    await vi.waitFor(() => expect(opened).toHaveLength(1))
    expect(opened[0]).toEqual({ method: 'mcpServers.problems', params: { ids: ['a'] } })
    expect(call).not.toHaveBeenCalled()

    controller.abort()
    await expect(read).rejects.toMatchObject({ name: 'AbortError' })
    // Closing the subscription aborts the host request; the host drops this caller's interest.
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })
})

describe('readMcpServerProblems on a paired host', () => {
  afterEach(() => {
    vi.useRealTimers()
    clearRuntimeCompatibilityCache()
  })

  it('gives up after 15 seconds when the host never replies, as its one-shot call did', async () => {
    vi.useFakeTimers()
    const unsubscribe = vi.fn()
    const opened: string[] = []
    vi.stubGlobal('window', {
      api: {
        runtimeEnvironments: {
          call: async (request: { method: string }) =>
            request.method === 'status.get'
              ? createCompatibleRuntimeStatusResponse()
              : { id: request.method, ok: false, error: { code: 'unexpected', message: '' } },
          // Connected, but the reply never comes.
          subscribe: async (request: { method: string }) => {
            opened.push(request.method)
            return { unsubscribe }
          },
          cancelSubscription: async () => {}
        }
      }
    })
    const read = readMcpServerProblems(
      { kind: 'environment', environmentId: 'paired' },
      { ids: ['a'], signal: new AbortController().signal }
    )
    const settled = read.catch((error: unknown) => error)
    // No waitFor here: under fake timers it advances the clock itself.
    await vi.advanceTimersByTimeAsync(0)
    expect(opened).toEqual(['mcpServers.problems'])

    await vi.advanceTimersByTimeAsync(14_999)
    expect(unsubscribe).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await expect(settled).resolves.toMatchObject({ name: 'RuntimeRpcDeadlineError' })
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })
})
