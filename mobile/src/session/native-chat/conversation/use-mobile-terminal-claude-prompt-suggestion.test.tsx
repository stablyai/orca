import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { useMobileTerminalClaudePromptSuggestion } from './use-mobile-terminal-claude-prompt-suggestion'

type Args = Parameters<typeof useMobileTerminalClaudePromptSuggestion>[0]
let renderer: ReactTestRenderer | null = null
let shown: string | null = null

function Chat(props: Args) {
  shown = useMobileTerminalClaudePromptSuggestion(props)
  return null
}

afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = null
})

it("shows only this chat's suggestion, and closes its stream once the chat is off screen", async () => {
  const client = createFakeRpcClient()
  const args: Args = {
    client,
    handle: 'pane-1',
    scope: 'host\0pane-1\0session-a',
    enabled: true
  }
  await act(async () => {
    renderer = create(createElement(Chat, args))
  })
  const emit = (frame: unknown) => act(async () => client.streams.at(-1)!.emit(frame))
  await emit({ type: 'suggestion', text: 'run the tests next' })
  expect(shown).toBe('run the tests next')

  // A new Claude session in the same pane opens its own stream and never shows the last one's words.
  const next = { ...args, scope: 'host\0pane-1\0session-b' }
  await act(async () => renderer!.update(createElement(Chat, next)))
  expect(shown).toBeNull()
  expect(client.streams).toHaveLength(2)
  expect(client.streams[0]!.unsubscribes).toBe(1)
  await emit({ type: 'suggestion', text: 'commit it' })
  expect(shown).toBe('commit it')

  await act(async () => renderer!.update(createElement(Chat, { ...next, enabled: false })))
  expect(shown).toBeNull()
  expect(client.streams[1]!.unsubscribes).toBe(1)
})
