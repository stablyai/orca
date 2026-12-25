// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { RelayedWslHostView } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { setRelayedWslHosts } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useFileExplorerShownReadError } from './use-file-explorer-shown-read-error'

afterEach(() => {
  setRelayedWslHosts([])
  useAppStore.setState(useAppStore.getInitialState())
})

it('names a removed host instead of its raw read error, until it is back', () => {
  const host: RelayedWslHostView = {
    environmentId: 'relayed-wsl:win:wsl%3Aubuntu',
    pairedEnvironmentId: 'win',
    pairedName: 'Desk PC',
    label: 'Ubuntu',
    distro: 'Ubuntu',
    relay: 'ready'
  }
  useAppStore.setState({
    activeWorktreeId: 'repo-1::/home/u/app',
    runtimeEnvironments: [
      {
        id: 'win',
        name: 'Desk PC',
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: null,
        runtimeId: null,
        endpoints: [],
        preferredEndpointId: ''
      }
    ],
    repos: [
      {
        id: 'repo-1',
        path: '/home/u/app',
        displayName: 'app',
        badgeColor: '',
        addedAt: 1,
        executionHostId: toRuntimeExecutionHostId(host.environmentId)
      }
    ]
  })
  setRelayedWslHosts([host])
  const { result } = renderHook(() => useFileExplorerShownReadError()('raw refusal'))
  expect(result.current).toBe('raw refusal')

  act(() => setRelayedWslHosts([], ['win']))
  expect(result.current).toBe('ubuntu on Desk PC is offline')

  act(() => setRelayedWslHosts([host]))
  expect(result.current).toBe('raw refusal')
})
