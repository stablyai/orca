// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const host = vi.hoisted(() => {
  const state: {
    lists: ({ checkBasis?: string } | Promise<{ checkBasis?: string }>)[]
    checks: { resolve: (value: unknown) => void; requestId?: string }[]
    cancels: (string | undefined)[]
    listeners: Set<() => void>
  } = { lists: [], checks: [], cancels: [], listeners: new Set() }
  return state
})

vi.mock('@/runtime/mcp-servers/mcp-servers-client', () => ({
  readMcpServerList: async () => ({
    servers: [{ id: 'id-1', detail: 'https://mcp.example.com' }],
    agentFiles: {},
    ...(await host.lists.shift())
  }),
  discoverMcpServers: async () => [],
  readMcpServerCheck: (_target: unknown, params: { requestId?: string }) =>
    new Promise((resolve) => host.checks.push({ resolve, requestId: params.requestId })),
  cancelMcpServerProblems: (_target: unknown, requestId?: string) => host.cancels.push(requestId)
}))
vi.mock('@/lib/mcp-servers-changed-window-event', () => ({
  onMcpServersChanged: (listener: () => void) => {
    host.listeners.add(listener)
    return () => host.listeners.delete(listener)
  }
}))
vi.mock('@/components/bots/bot-tools-client', () => ({
  botToolErrorMessage: () => 'failed'
}))

afterEach(() => {
  cleanup()
  host.lists.length = 0
  host.checks.length = 0
  host.cancels.length = 0
  host.listeners.clear()
})

const failed = { 'id-1': { kind: 'failed' } }

async function settingsWithCheck(basis: string) {
  const { useMcpServers } = await import('./use-mcp-servers')
  host.lists.push({ checkBasis: basis })
  const view = renderHook(() => useMcpServers({ kind: 'local' }, true))
  await act(async () => {
    host.checks[0]?.resolve({ problems: failed, checkBasis: basis })
  })
  return view
}

describe('useMcpServers checks', () => {
  it('drops a shown check once a list read after it names other settings, with no notice', async () => {
    const { result } = await settingsWithCheck('a')
    expect(result.current.problems).toEqual(failed)
    // The host's Arguments changed and no notice reached this window; a later read shows it.
    host.lists.push({ checkBasis: 'b' })
    await act(async () => {
      result.current.reload()
    })
    expect(result.current.problems).toEqual({})
  })

  it('keeps a shown check while the list read after it names the same settings', async () => {
    const { result } = await settingsWithCheck('a')
    host.lists.push({ checkBasis: 'a' })
    await act(async () => {
      result.current.reload()
    })
    expect(result.current.problems).toEqual(failed)
  })

  it.each([{ ids: undefined }, { ids: ['id-1'] }])(
    'rejects a delayed check after a newer list names other settings (ids: $ids)',
    async ({ ids }) => {
      const { useMcpServers } = await import('./use-mcp-servers')
      host.lists.push({ checkBasis: 'a' })
      const { result } = renderHook(() => useMcpServers({ kind: 'local' }))
      let accepted: unknown = 'pending'
      await act(async () => {
        void result.current.checkProblems(ids).then((found) => {
          accepted = found
        })
      })
      host.lists.push({ checkBasis: 'b' })
      await act(async () => {
        result.current.reload()
      })
      await act(async () => {
        host.checks[0]?.resolve({ problems: failed, checkBasis: 'a' })
      })
      expect(accepted).toBeNull()
      expect(result.current.problems).toEqual({})
      expect(result.current.checkingProblems).toBe(false)
    }
  )

  it('keeps a newer check when an older pending list answers under other settings', async () => {
    const { useMcpServers } = await import('./use-mcp-servers')
    host.lists.push({ checkBasis: 'a' })
    const { result } = renderHook(() => useMcpServers({ kind: 'local' }))
    await act(async () => {})
    let answerList: (value: { checkBasis: string }) => void = () => {}
    host.lists.push(new Promise((resolve) => (answerList = resolve)))
    await act(async () => {
      result.current.reload()
      void result.current.checkProblems()
    })
    await act(async () => {
      host.checks[0]?.resolve({ problems: failed, checkBasis: 'b' })
    })
    await act(async () => {
      answerList({ checkBasis: 'a' })
    })
    expect(result.current.problems).toEqual(failed)
  })

  it('lets go of only its own check when the page closes', async () => {
    const { useMcpServers } = await import('./use-mcp-servers')
    host.lists.push({ checkBasis: 'a' })
    const { unmount } = renderHook(() => useMcpServers({ kind: 'local' }, true))
    const [check] = host.checks
    expect(check?.requestId).toEqual(expect.any(String))
    unmount()
    expect(host.cancels).toEqual([check?.requestId])
  })

  it('does not cancel a resolved check when the page closes', async () => {
    const { unmount } = await settingsWithCheck('a')
    const [check] = host.checks
    expect(check?.requestId).toEqual(expect.any(String))
    unmount()
    expect(host.cancels).toEqual([])
  })
})
