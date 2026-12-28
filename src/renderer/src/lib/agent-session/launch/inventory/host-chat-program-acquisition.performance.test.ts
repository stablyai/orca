// Perf contract for #73413: callers inject a getState that copies the whole store, so each store write during discovery reads it once.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { worktreeLaunchWorkspace } from '../routing/agent-launch-route-input'
import {
  AgentLaunchChoiceCancelled,
  acquireAgentLaunchChoices
} from './host-chat-program-acquisition'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('reads the injected state once per store write while discovery is pending', async () => {
  let reads = 0
  const action = new AbortController()
  const choices = acquireAgentLaunchChoices(
    worktreeLaunchWorkspace('repo-1::/workspace'),
    () => new Promise(() => {}),
    action.signal,
    false,
    () => {
      reads += 1
      return useAppStore.getState()
    }
  )
  reads = 0

  useAppStore.setState({ agentStatusEpoch: 1 })
  expect(reads).toBe(1)

  action.abort()
  await expect(choices).rejects.toBeInstanceOf(AgentLaunchChoiceCancelled)
  reads = 0
  useAppStore.setState({ agentStatusEpoch: 2 })
  expect(reads).toBe(0)
})
