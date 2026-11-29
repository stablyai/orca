import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { useMobileTerminalClaudePromptSuggestion } from './use-mobile-terminal-claude-prompt-suggestion'
import { useMobileNativeChatPromptSuggestionOffer } from '../composer/suggestions/use-mobile-native-chat-prompt-suggestion-offer'

type Args = Parameters<typeof useMobileTerminalClaudePromptSuggestion>[0]
let renderer: ReactTestRenderer | null = null
let composer: ReturnType<typeof useMobileNativeChatPromptSuggestionOffer> | null = null

function Composer(props: Args) {
  const suggestion = useMobileTerminalClaudePromptSuggestion(props)
  composer = useMobileNativeChatPromptSuggestionOffer({
    suggestion,
    offerable: true,
    getComposerEditGeneration: () => 0,
    getSendCompletionGeneration: () => 0,
    fill: () => {}
  })
  return null
}

afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = null
})

it('keeps a dismissal through a repaint, and offers the same words after the next turn', async () => {
  const client = createFakeRpcClient()
  const args: Args = {
    client,
    handle: 'pane-1',
    scope: 'host\0pane-1\0session-c',
    turnEndedAt: 1000,
    enabled: true
  }
  await act(async () => {
    renderer = create(createElement(Composer, args))
  })
  const emit = (frame: unknown) => act(async () => client.streams.at(-1)!.emit(frame))
  await emit({ type: 'suggestion', text: 'run the tests next' })
  expect(composer!.offered?.text).toBe('run the tests next')
  await act(async () => composer!.dismiss(composer!.offered))
  expect(composer!.offered).toBeNull()

  // Output withdrew it and the screen settled on it again: still the dismissed suggestion.
  await emit({ type: 'suggestion', text: null })
  await emit({ type: 'suggestion', text: 'run the tests next' })
  expect(composer!.offered).toBeNull()

  // The next turn offers the same words: a new suggestion.
  await emit({ type: 'suggestion', text: null })
  await act(async () => renderer!.update(createElement(Composer, { ...args, turnEndedAt: 2000 })))
  await emit({ type: 'suggestion', text: 'run the tests next' })
  expect(composer!.offered?.text).toBe('run the tests next')
})
