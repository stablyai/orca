// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  useNativeChatBotMaySwitchAgent,
  useNativeChatSwitchBot
} from './use-native-chat-switch-bot'

const { useBotForChat, useBotForWorkspace } = vi.hoisted(() => ({
  useBotForChat: vi.fn(),
  useBotForWorkspace: vi.fn()
}))
vi.mock('@/lib/bots/workspaces/bot-workspace', () => ({ useBotForChat, useBotForWorkspace }))

const remote = { kind: 'environment' as const, environmentId: 'env-1' }

afterEach(() => {
  cleanup()
  useBotForChat.mockReset()
  useBotForWorkspace.mockReset()
})

it("sends a side chat's switch to its home's bot on the chat's host", () => {
  useBotForChat.mockReturnValue({ id: 'bot-1', hostId: 'env-1' })
  const hook = renderHook(() => useNativeChatSwitchBot(null, 'folder:reviewer', remote))
  expect(useBotForChat).toHaveBeenCalledWith({ worktreeId: 'folder:reviewer', target: remote })
  expect(hook.result.current).toEqual({ id: 'bot-1', hostId: 'env-1' })
})

it("prefers the chat's owner bot", () => {
  useBotForChat.mockReturnValue({ id: 'bot-1', hostId: 'local' })
  const hook = renderHook(() =>
    useNativeChatSwitchBot({ id: 'bot-2', hostId: 'local' }, 'folder:reviewer', remote)
  )
  expect(hook.result.current).toEqual({ id: 'bot-2', hostId: 'local' })
})

it('has no bot outside a bot home', () => {
  useBotForChat.mockReturnValue(null)
  const hook = renderHook(() => useNativeChatSwitchBot(null, null, remote))
  expect(useBotForChat).toHaveBeenCalledWith(null)
  expect(hook.result.current).toBeNull()
})

it('lets a side chat on a bot page switch agents though no bot owns the chat', () => {
  useBotForWorkspace.mockReturnValue({ id: 'bot-1' })
  const hook = renderHook(() => useNativeChatBotMaySwitchAgent(null, 'folder:reviewer'))
  expect(useBotForWorkspace).toHaveBeenCalledWith('folder:reviewer')
  expect(hook.result.current).toBe(true)
})

it("lets a bot's own chat switch agents and keeps an ordinary chat from it", () => {
  useBotForWorkspace.mockReturnValue(null)
  expect(
    renderHook(() => useNativeChatBotMaySwitchAgent({ id: 'bot-2' }, null)).result.current
  ).toBe(true)
  expect(renderHook(() => useNativeChatBotMaySwitchAgent(null, 'wt-1')).result.current).toBe(false)
})
