import { afterEach, describe, expect, it, vi } from 'vitest'
import { mobileNativeChatWithoutLeadingName } from './mobile-native-chat-step-words'

describe('mobileNativeChatWithoutLeadingName', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('drops a capitalized sender name when the host locale lowercases I differently', () => {
    const lower = String.prototype.toLocaleLowerCase
    vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (
      this: string,
      locales?: string | string[]
    ) {
      return lower.call(this, locales ?? 'tr-TR')
    })

    expect('Ivy wrote back'.toLocaleLowerCase()).toBe('ıvy wrote back')
    expect(mobileNativeChatWithoutLeadingName('Ivy wrote back', 'ivy')).toBe('wrote back')
  })
})
