import { describe, expect, it } from 'vitest'
import {
  nativeChatModelSearchIndex,
  nativeChatModelSearchMatcher
} from '../../../../../shared/native-chat/input/session-options/native-chat-model-search'
import { modelProviderPresentation } from './model-provider'

describe('model provider presentation', () => {
  it('distinguishes identically named models by their route', () => {
    expect(modelProviderPresentation('tokenswitch/flash', 'Flash')).toEqual({
      label: 'Flash · Token Switch',
      provider: { id: 'tokenswitch', name: 'Token Switch' }
    })
    expect(modelProviderPresentation('luma/flash', 'Flash')).toEqual({
      label: 'Flash · Luma',
      provider: { id: 'luma', name: 'Luma' }
    })
  })

  it('reads the provider from DeepSeek Harness ACP model IDs', () => {
    expect(modelProviderPresentation('["tokenswitch","flash"]', 'Flash')).toMatchObject({
      label: 'Flash · Token Switch'
    })
    expect(modelProviderPresentation('["luma","flash"]', 'Flash')).toMatchObject({
      label: 'Flash · Luma'
    })
  })

  it('can find one provider among same-named choices', () => {
    const choices = [
      { value: '["tokenswitch","flash"]', label: 'Flash' },
      { value: '["luma","flash"]', label: 'Flash' }
    ]
    const indexed = nativeChatModelSearchIndex(choices, (choice) => choice.label)
    const matches = nativeChatModelSearchMatcher('flash luma')
    const matchingChoices = choices.filter((choice) => matches?.(indexed.get(choice.value) ?? ''))
    expect(
      matchingChoices.map((choice) => modelProviderPresentation(choice.value, choice.label).label)
    ).toEqual(['Flash · Luma'])
  })

  it('uses explicit channel labels for model IDs without a recognized prefix', () => {
    expect(modelProviderPresentation('flash', 'Flash · Luma')).toEqual({
      label: 'Flash · Luma',
      provider: { id: 'luma', name: 'Luma' }
    })
    expect(modelProviderPresentation('flash', 'Luma Flash')).toEqual({
      label: 'Luma Flash',
      provider: undefined
    })
  })

  it('uses the direct route when a stale label names another channel', () => {
    expect(modelProviderPresentation('tokenswitch/flash', 'Flash · Luma')).toEqual({
      label: 'Flash · Token Switch',
      provider: { id: 'tokenswitch', name: 'Token Switch' }
    })
  })
})
