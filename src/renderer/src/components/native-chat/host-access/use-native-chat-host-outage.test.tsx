// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { useNativeChatHostOutage } from './use-native-chat-host-outage'

afterEach(() => {
  vi.useRealTimers()
  setRelayedWslHosts([])
})

it('says a removed relayed WSL host is offline, with no Reconnect, instead of reconnecting', () => {
  vi.useFakeTimers()
  const host: RelayedWslHostView = {
    environmentId: 'relayed-wsl:win:wsl%3Aubuntu',
    pairedEnvironmentId: 'win',
    pairedName: 'Desk PC',
    label: 'Ubuntu',
    distro: 'Ubuntu',
    relay: 'ready'
  }
  setRelayedWslHosts([host])
  const { result } = renderHook(() =>
    useNativeChatHostOutage({ kind: 'environment', environmentId: host.environmentId })
  )
  act(() => vi.advanceTimersByTime(10_000))
  expect(result.current?.kind).toBe('reconnecting')

  act(() => setRelayedWslHosts([], ['win']))

  expect(result.current).toMatchObject({ kind: 'offline', canReconnect: false })
})
