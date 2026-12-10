// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { getRuntimeAgentInventoryKey } from '@/store/slices/agent-inventory/runtime-agent-inventory-key'
import { useAgentHomeDetection } from './useAgentHomeDetection'

const ENV = 'env-1'
const WORKSPACE = 'folder:home-detection-test'

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('scans a remote host with a cached agent list at most once across repeated visits', () => {
  const refresh = vi.fn(async () => [])
  const ensure = vi.fn(async () => [])
  useAppStore.setState({
    groupsByWorktree: {
      [WORKSPACE]: [{ id: 'g1', worktreeId: WORKSPACE, activeTabId: null, tabOrder: [] }]
    },
    activeGroupIdByWorktree: { [WORKSPACE]: 'g1' },
    runtimeDetectedAgentIds: { [getRuntimeAgentInventoryKey(ENV, WORKSPACE)]: ['claude'] },
    refreshRuntimeDetectedAgents: refresh,
    ensureRuntimeDetectedAgents: ensure
  } as never)

  for (let visit = 0; visit < 3; visit += 1) {
    renderHook(() =>
      useAgentHomeDetection(WORKSPACE, {
        kind: 'runtime',
        environmentId: ENV,
        worktreeId: WORKSPACE
      })
    ).unmount()
  }

  expect(refresh.mock.calls.length + ensure.mock.calls.length).toBeLessThanOrEqual(1)
})
