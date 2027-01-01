// @vitest-environment happy-dom
import { renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { NativeChatHostOutage } from './use-native-chat-host-outage'
import { useNativeChatHostSendGate } from './use-native-chat-host-send-gate'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async () => {
    throw new Error('forbidden')
  }
}))

const TARGET = { kind: 'environment', environmentId: 'env-1' } as const

it('offers to check the permissions again only while the host is up', async () => {
  const offline: NativeChatHostOutage = {
    kind: 'offline',
    environmentId: 'env-1',
    hostLabel: 'ubuntu on Desk PC',
    canReconnect: false
  }
  const hostUp: { outage: NativeChatHostOutage | null } = { outage: null }
  const { result, rerender } = renderHook(
    ({ outage }) => useNativeChatHostSendGate(TARGET, 'claude', outage, null),
    { initialProps: hostUp }
  )
  await waitFor(() => expect(result.current.notice?.action?.label).toBe('Check again'))

  rerender({ outage: offline })
  expect(result.current).toEqual({
    sendBlockedReason: 'ubuntu on Desk PC is offline',
    notice: null
  })
})
