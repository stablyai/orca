// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type * as BotHosts from '@/lib/bot-hosts'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { NativeChatHostOutage } from '../native-chat/host-access/use-native-chat-host-outage'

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
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  botTarget: () => ({ kind: 'environment', environmentId: 'env-1' })
}))
vi.mock('../native-chat/host-access/use-native-chat-host-outage', () => ({
  useNativeChatHostOutage: () => currentOutage
}))
vi.mock('../native-chat/host-access/use-native-chat-host-outage-notice', () => ({
  useNativeChatHostOutageNotice: (outage: NativeChatHostOutage | null) =>
    outage
      ? { key: 'host-outage', kind: 'host', tone: 'muted', text: `${outage.hostLabel} is down` }
      : null
}))

import { useBotGroupRoomNotices } from './use-bot-group-composer-room'

describe('useBotGroupRoomNotices', () => {
  it('shows the outage in place of the send error, and drops the error when the host returns', () => {
    const group = { hostId: 'local' } as BotGroup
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
    expect(result.current.notices.map((notice) => notice.text)).toEqual(['Remote Mac is down'])

    currentOutage = null
    act(() => regainListeners.get('env-1')?.forEach((listener) => listener()))
    expect(result.current.notices).toEqual([])
  })
})
