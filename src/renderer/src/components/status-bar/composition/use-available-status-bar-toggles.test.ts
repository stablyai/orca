// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '../../../store/index'
import { useAvailableStatusBarToggles } from './use-available-status-bar-toggles'

vi.mock('../../../store/index', async () => {
  const { create } = await import('zustand')
  return {
    useAppStore: create(() => ({ detectedAgentIds: ['claude'], runtimeEnvironments: [] }))
  }
})

afterEach(cleanup)

it('keeps remote CLI toggles visible and filters missing local CLIs when the remote is removed', () => {
  const toggles = [
    { id: 'claude' },
    { id: 'antigravity' },
    { id: 'codex' },
    { id: 'ports' }
  ] as const
  const { result } = renderHook(() => useAvailableStatusBarToggles(toggles))
  const remote = {
    id: 'remote',
    name: 'Remote',
    createdAt: 0,
    updatedAt: 0,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [],
    preferredEndpointId: 'remote'
  }
  act(() => useAppStore.setState({ runtimeEnvironments: [remote] }))
  expect(result.current).toEqual(toggles)
  act(() => useAppStore.setState({ runtimeEnvironments: [] }))
  expect(result.current.map(({ id }) => id)).toEqual(['claude', 'ports'])
})
