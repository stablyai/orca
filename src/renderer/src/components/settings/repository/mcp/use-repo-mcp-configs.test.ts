// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  makeRepo,
  makeWorktree
} from '@/components/worktree-jump/worktree-jump-palette-test-fixtures'
import { useAppStore } from '@/store'
import { useRepoMcpConfigs } from './use-repo-mcp-configs'

vi.mock('@/runtime/mcp/configuration/mcp-config-inspection', () => ({
  loadMcpConfigInspections: async () => []
}))

const initialState = useAppStore.getState()

afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
})

it('discards starter confirmation across a checkout fallback and return', async () => {
  const hostId = 'runtime:paired' as const
  const repo = { ...makeRepo(), executionHostId: hostId }
  const checkout = makeWorktree('repo-1::/feature', 'Feature', { hostId, path: '/feature' })
  const main = makeWorktree('repo-1::/main', 'Main', {
    hostId,
    path: '/main',
    isMainWorktree: true
  })
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { [repo.id]: [main, checkout] },
    activeWorktreeId: checkout.id
  })
  const { result } = renderHook(() => useRepoMcpConfigs(repo))
  await act(() => result.current.handleCreateStarter())
  expect(result.current.createConfirm).toBe(true)

  await act(async () => {
    useAppStore.setState({ activeWorktreeId: null })
  })
  expect(result.current.createConfirm).toBe(false)
  await act(async () => {
    useAppStore.setState({ activeWorktreeId: checkout.id })
  })
  expect(result.current.createConfirm).toBe(false)
})
