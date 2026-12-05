// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const host = vi.hoisted(() => {
  const state: {
    reads: { resolve: (value: unknown) => void; requestId: string }[]
    cancels: (string | undefined)[]
    changed: (() => void) | null
  } = { reads: [], cancels: [], changed: null }
  return state
})

vi.mock('@/runtime/mcp-servers/mcp-servers-client', () => ({
  readMcpServerProblems: (_target: unknown, params: { requestId: string }) =>
    new Promise((resolve) => host.reads.push({ resolve, requestId: params.requestId })),
  cancelMcpServerProblems: (_target: unknown, requestId?: string) => host.cancels.push(requestId)
}))
vi.mock('@/lib/mcp-servers-changed-window-event', () => ({
  onMcpServersChanged: (listener: () => void) => {
    host.changed = listener
    return () => {
      host.changed = null
    }
  }
}))
vi.mock('@/components/bots/bot-tools-client', () => ({
  botToolErrorMessage: () => 'failed'
}))

afterEach(() => {
  cleanup()
  host.reads.length = 0
  host.cancels.length = 0
})

describe('useOrcaMcpProblems', () => {
  it('drops the tray’s check, a late answer too, once the list or its Arguments change', async () => {
    const { useOrcaMcpProblems } = await import('./use-orca-mcp-problems')
    const { result } = renderHook(() => useOrcaMcpProblems({ kind: 'local' }, 'codex', 'id-1'))
    const [read] = host.reads
    act(() => host.changed?.())
    expect(host.cancels).toEqual([read?.requestId])
    await act(async () => {
      read?.resolve({ 'id-1': { kind: 'failed' } })
    })
    expect(result.current).toEqual({ problems: {}, checking: false })
  })

  it('shows the answer of a check nothing changed under', async () => {
    const { useOrcaMcpProblems } = await import('./use-orca-mcp-problems')
    const { result } = renderHook(() => useOrcaMcpProblems({ kind: 'local' }, 'codex', 'id-1'))
    await act(async () => {
      host.reads[0]?.resolve({ 'id-1': { kind: 'failed' } })
    })
    expect(result.current).toEqual({ problems: { 'id-1': { kind: 'failed' } }, checking: false })
  })
})
