import { afterEach, expect, it } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { NativeChatPromptSuggestionKeep } from '#shared/native-chat/settings/native-chat-appearance-settings'
import { useAppStore } from '@/store'
import {
  ageNativeChatKeptSuggestions,
  keepNativeChatSuggestion,
  readNativeChatKeptSuggestions
} from './native-chat-kept-suggestions'

const initialSettings = useAppStore.getState().settings

function setKeep(nativeChatPromptSuggestionKeep: NativeChatPromptSuggestionKeep): void {
  useAppStore.setState({
    settings: { ...getDefaultSettings('/tmp'), nativeChatPromptSuggestionKeep }
  })
}

afterEach(() => useAppStore.setState({ settings: initialSettings }))

// Regression: a suggestion the user saw removed came back once the setting was raised again.
it('lowering the setting removes expired suggestions for good, in every chat', () => {
  setKeep(3)
  for (const chat of ['first', 'second']) {
    keepNativeChatSuggestion(chat, { id: '1', text: 'older' })
    ageNativeChatKeptSuggestions(chat, 'something else', 3)
    ageNativeChatKeptSuggestions(chat, 'something else', 3)
    keepNativeChatSuggestion(chat, { id: '2', text: 'newer' })
  }

  setKeep(1)
  setKeep(3)

  for (const chat of ['first', 'second']) {
    expect(readNativeChatKeptSuggestions(chat).items.map(({ text }) => text)).toEqual(['newer'])
  }
})
