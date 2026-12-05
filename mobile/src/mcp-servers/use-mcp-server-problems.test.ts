import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { PhoneMcpServer } from './mcp-server-operations'

type ClientEvent = { type: string; replayed?: true }

const host = vi.hoisted(() => {
  const state: {
    reads: { requestId: string; resolve: (value: unknown) => void }[]
    cancels: { requestId: string }[]
    listener: ((event: ClientEvent) => void) | null
  } = { reads: [], cancels: [], listener: null }
  return state
})

vi.mock('./mcp-server-operations', () => ({
  mcpServerProblemsRead: {
    request: (_client: unknown, params: { requestId: string }) =>
      new Promise((resolve) => host.reads.push({ ...params, resolve })),
    interpret: (reply: unknown) => reply
  },
  mcpServerProblemsCancel: {
    request: async (_client: unknown, params: { requestId: string }) => {
      host.cancels.push(params)
    }
  }
}))
vi.mock('../transport/connection/shared-client-events', () => ({
  subscribeSharedClientEvents: (_client: unknown, listener: (event: ClientEvent) => void) => {
    host.listener = listener
    return () => {
      host.listener = null
    }
  }
}))
// The real hook's `answered` keeps its identity across renders.
const shown = vi.hoisted(() => ({ answered: () => {}, stale: false }))
vi.mock('./mcp-check-basis', () => ({
  useShownCheckBasis: () => shown
}))

const { useMcpServerProblems } = await import('./use-mcp-server-problems')

const client = createFakeRpcClient()
const servers: PhoneMcpServer[] = [
  {
    id: 'id-1',
    name: 'docs',
    transport: 'http',
    detail: 'https://mcp.example.com',
    remote: false,
    agentsOff: [],
    workspaces: { later: false, on: [], off: [] },
    sharedProcess: false
  }
]

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  host.reads.length = 0
  host.cancels.length = 0
  host.listener = null
})

describe('useMcpServerProblems', () => {
  it.each([false, true])(
    'rechecks after a replayed ready and rejects the canceled answer (already invalidated: %s)',
    async (alreadyInvalidated) => {
      let problems: ReturnType<typeof useMcpServerProblems> = {}
      function Harness() {
        problems = useMcpServerProblems('host-1', client, servers, true, 0)
        return null
      }
      await act(async () => {
        renderer = create(createElement(Harness))
      })
      if (alreadyInvalidated) {
        await act(async () => {
          host.listener?.({ type: 'mcpServersChanged' })
        })
      }
      await act(async () => {
        host.listener?.({ type: 'ready', replayed: true })
      })
      expect(host.reads).toHaveLength(2)
      const [old, current] = host.reads
      expect(current?.requestId).not.toBe(old?.requestId)
      await act(async () => {
        old?.resolve({ problems: { 'id-1': { kind: 'failed', detail: 'old' } }, checkBasis: 'a' })
      })
      expect(problems).toEqual({})
      const fresh = { 'id-1': { kind: 'failed', detail: 'current' } }
      await act(async () => {
        current?.resolve({ problems: fresh, checkBasis: 'b' })
      })
      expect(problems).toEqual(fresh)
    }
  )

  it('checks again and listens for invalidation after a successful check reconnects', async () => {
    function Harness({ online }: { online: boolean }) {
      useMcpServerProblems('host-1', client, servers, online, 0)
      return null
    }
    await act(async () => {
      renderer = create(createElement(Harness, { online: true }))
    })
    await act(async () => {
      host.reads[0]?.resolve({ problems: {}, checkBasis: 'a' })
    })
    await act(async () => {
      renderer?.update(createElement(Harness, { online: true }))
    })
    expect(host.reads).toHaveLength(1)
    await act(async () => {
      renderer?.update(createElement(Harness, { online: false }))
    })
    await act(async () => {
      renderer?.update(createElement(Harness, { online: true }))
    })
    expect(host.reads).toHaveLength(2)
    expect(host.listener).not.toBeNull()
    await act(async () => {
      host.listener?.({ type: 'mcpServersChanged' })
    })
    expect(host.cancels.at(-1)).toEqual({ requestId: host.reads[1]?.requestId })
  })

  it('lets go of its running check once the list or its Arguments change', async () => {
    function Harness() {
      useMcpServerProblems('host-1', client, servers, true, 0)
      return null
    }
    await act(async () => {
      renderer = create(createElement(Harness))
    })
    const [read] = host.reads
    expect(read?.requestId).toEqual(expect.any(String))
    // Arguments changed: the same servers, so the page's check does not run again.
    await act(async () => {
      host.listener?.({ type: 'mcpServersChanged' })
    })
    expect(host.cancels).toEqual([{ requestId: read?.requestId }])
  })
})
