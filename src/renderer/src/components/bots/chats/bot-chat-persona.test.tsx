// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useBotChatPersona } from './bot-chat-persona'
import { clearBotHostListing, listTwinBots, movedBot } from '../hosts/bot-host-twins.test-fixture'

afterEach(() => {
  cleanup()
  clearBotHostListing()
})

it("greets a new chat in a shared home as the bot on the chat's host", () => {
  listTwinBots([movedBot])
  const name = (target: RuntimeClientTarget) =>
    renderHook(() => useBotChatPersona({ worktreeId: 'folder:home', target })).result.current?.name
  expect(name({ kind: 'environment', environmentId: 'env-1' })).toBe('Bot')
  expect(name({ kind: 'local' })).toBe('Bot | Local Backup')
})
