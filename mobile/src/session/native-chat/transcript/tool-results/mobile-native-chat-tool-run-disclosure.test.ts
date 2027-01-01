import { describe, expect, it } from 'vitest'
import {
  mobileNativeChatToolRunFlat,
  mobileNativeChatToolRunInitialOpen
} from './mobile-native-chat-tool-run-disclosure'

describe('tool run initial open state', () => {
  it('keeps the existing failure-opens behavior when the setting is off', () => {
    expect(mobileNativeChatToolRunInitialOpen(0, false)).toBe(false)
    expect(mobileNativeChatToolRunInitialOpen(2, false)).toBe(true)
  })

  it('starts collapsed even with failures when collapse by default is on', () => {
    expect(mobileNativeChatToolRunInitialOpen(0, true)).toBe(false)
    expect(mobileNativeChatToolRunInitialOpen(2, true)).toBe(false)
  })
})

describe('tool run flat listing', () => {
  it('lists steps directly only when flat and the setting is off', () => {
    expect(mobileNativeChatToolRunFlat(true, false)).toBe(true)
    expect(mobileNativeChatToolRunFlat(true, true)).toBe(false)
    expect(mobileNativeChatToolRunFlat(false, false)).toBe(false)
    expect(mobileNativeChatToolRunFlat(false, true)).toBe(false)
  })
})
