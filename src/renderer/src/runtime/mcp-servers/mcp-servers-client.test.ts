import { afterEach, describe, expect, it, vi } from 'vitest'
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
