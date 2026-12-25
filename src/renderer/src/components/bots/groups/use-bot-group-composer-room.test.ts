// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { NativeChatHostOutage } from '../../native-chat/host-access/use-native-chat-host-outage'

const regainListeners = new Map<string, Set<() => void>>()
let currentOutage: NativeChatHostOutage | null = null

vi.mock('@/runtime/hosts/connections/runtime-host-contact-regained', () => ({
  subscribeRuntimeHostContactRegained: (environmentId: string, listener: () => void) => {
    const listeners = regainListeners.get(environmentId) ?? new Set()
    regainListeners.set(environmentId, listeners)
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
}))
vi.mock('../../native-chat/host-access/use-native-chat-host-outage', () => ({
  useNativeChatHostOutage: () => currentOutage
}))
import { useBotGroupRoomNotices } from './use-bot-group-composer-room'

describe('useBotGroupRoomNotices', () => {
  it('shows the outage in place of the send error, and drops the error when the host returns', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a paired host's group carries a runtime host id.
    const group = { hostId: toRuntimeExecutionHostId('env-1') } as unknown as BotGroup
    const { result, rerender } = renderHook(() => useBotGroupRoomNotices(group))
    act(() => result.current.setError("Couldn't send"))
    expect(result.current.notices.map((notice) => notice.text)).toEqual(["Couldn't send"])

    currentOutage = {
      kind: 'reconnecting',
      environmentId: 'env-1',
      hostLabel: 'Remote Mac',
      canReconnect: false
    }
    rerender()
    expect(result.current.notices.map((notice) => notice.text)).toEqual([
      'Remote Mac is reconnecting…'
    ])

    currentOutage = null
    act(() => regainListeners.get('env-1')?.forEach((listener) => listener()))
    expect(result.current.notices).toEqual([])
  })
})
