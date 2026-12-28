// @vitest-environment happy-dom
import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const callRuntimeRpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))
vi.mock('./bots-changed-window-event', () => ({ onBotsChanged: () => () => {} }))
vi.mock('./bot-catalog-snapshot', () => ({
  readBots: () => [],
  readHostBots: () => [],
  subscribeToBotChanges: () => () => {}
}))
vi.mock('./bot-hosts', () => ({
  botHostTarget: () => ({ kind: 'local' }),
  forEachBotHost: async (each: (host: { hostId: string }) => void) => each({ hostId: 'local' })
}))
vi.mock('./workspace/ownership/window-ownership-client', () => ({
  isWorkspaceOwnedByThisWindow: () => true
}))

import { useBotOwnsChat } from './bot-own-work'

describe('useBotOwnsChat', () => {
  it('claims no chat until the host has said whose work is whose', async () => {
    let answer = (_value: unknown): void => {}
    callRuntimeRpc.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const { result } = renderHook(() => useBotOwnsChat({ id: 'bot-1', hostId: 'local' }))
    expect(result.current({ chatId: 'mine' })).toBe(false)
    answer({
      chats: {},
      othersWork: {
        'bot-1': {
          chatIds: ['theirs'],
          paneKeys: [],
          dispatchIds: [],
          workspaces: [],
          automationIds: []
        }
      }
    })
    await waitFor(() => expect(result.current({ chatId: 'mine' })).toBe(true))
    expect(result.current({ chatId: 'theirs' })).toBe(false)
  })
})
