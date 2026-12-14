import { createElement } from 'react'
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { useNewWorkspaceAgentSelection } from './use-new-workspace-agent-selection'
import { useNewWorkspaceExecutionTarget } from './use-new-workspace-execution-target'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))

it('keeps verified agents after a refresh failure and scopes them to the requested project', async () => {
  const client = createFakeRpcClient()
  const cache = new QueryClient()
  let mounted: ReactTestRenderer | undefined
  let latest: ReturnType<typeof useNewWorkspaceAgentSelection> | undefined
  let failed = false

  function Picker({ repoId }: { repoId: string }) {
    const target = useNewWorkspaceExecutionTarget({
      client,
      hostId: 'host-1',
      executionHostId: 'local',
      connectionId: null,
      visible: true,
      repoId
    })
    latest = useNewWorkspaceAgentSelection({
      visible: true,
      runtimeSettings: { defaultTuiAgent: 'dsh' },
      detection: target.agentDetection
    })
    failed = target.agentDetection.failed
    return null
  }

  function view(repoId: string) {
    return createElement(QueryClientProvider, { client: cache }, createElement(Picker, { repoId }))
  }

  const ids = () => latest?.picker.options.map((option) => option.id)
  const drainQueryUpdates = async (): Promise<void> => {
    for (let round = 0; round < 2; round++) {
      await new Promise<void>((resolve) => notifyManager.schedule(resolve))
    }
  }

  try {
    await act(async () => {
      mounted = create(view('repo-a'))
    })
    expect(ids()).toEqual(['__blank__'])
    expect(latest?.canCreateWithAgent).toBe(false)
    await act(async () => {
      expect(client.requests).toHaveLength(1)
      client.requests[0]?.resolve(rpcSuccess('detected-a', ['codex', 'antigravity', 'dsh']))
      await drainQueryUpdates()
    })
    expect(ids()).toEqual(['codex', 'antigravity', 'dsh', '__blank__'])
    expect(latest?.selectedAgent.id).toBe('dsh')

    act(() => mounted?.unmount())
    await act(async () => {
      mounted = create(view('repo-a'))
    })
    await act(async () => {
      client.requests.at(-1)?.reject(new Error('temporary timeout'))
      await drainQueryUpdates()
    })
    expect(failed).toBe(true)
    expect(ids()).toEqual(['codex', 'antigravity', 'dsh', '__blank__'])
    expect(latest?.selectedAgent.id).toBe('dsh')

    await act(async () => mounted?.update(view('repo-b')))
    expect(ids()).toEqual(['__blank__'])
    expect(latest?.canCreateWithAgent).toBe(false)
    await act(async () => {
      client.requests.at(-1)?.resolve(rpcSuccess('detected-b', []))
      await drainQueryUpdates()
    })
    expect(latest?.canCreateWithAgent).toBe(true)
    expect(latest?.selectedAgent.id).toBe('__blank__')
  } finally {
    act(() => mounted?.unmount())
    cache.clear()
  }
})
