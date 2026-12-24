import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockTranslate } = vi.hoisted(() => ({
  mockTranslate: vi.fn((_key: string, fallback: string) => fallback)
}))

vi.mock('@/i18n/i18n', () => ({ translate: mockTranslate }))

import { translatedSessionChoiceLabel } from './native-chat-session-option-labels-text'

describe('translatedSessionChoiceLabel', () => {
  beforeEach(() => {
    mockTranslate.mockImplementation((_key, fallback) => fallback)
  })

  it('translates a known level value regardless of catalog label spelling', () => {
    mockTranslate.mockImplementation((key, fallback) =>
      key === 'components.native-chat.composer.optionValue.xhigh' ? '极高' : fallback
    )
    expect(translatedSessionChoiceLabel({ value: 'xhigh', label: 'XHigh' }, 'effort')).toBe('极高')
    expect(translatedSessionChoiceLabel({ value: 'xhigh', label: 'Extra' }, 'effort')).toBe('极高')
  })

  it('keeps the catalog label under the English locale (translation identical to shared copy)', () => {
    expect(translatedSessionChoiceLabel({ value: 'xhigh', label: 'XHigh' }, 'effort')).toBe('XHigh')
  })

  it('passes unknown values through as the catalog label', () => {
    expect(translatedSessionChoiceLabel({ value: 'moon', label: 'Moonlight' }, 'effort')).toBe(
      'Moonlight'
    )
  })
})
