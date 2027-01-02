import { describe, expect, it } from 'vitest'
import {
  mobileNativeChatToolRunFlat,
  mobileNativeChatToolRunHeaderText,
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

describe('tool run header text', () => {
  const base = {
    live: true,
    latestWords: 'Run tests',
    sentence: 'Running 2 commands',
    fallbackLabel: '2 tool calls'
  }

  it('names the current step while live when the setting is off', () => {
    expect(mobileNativeChatToolRunHeaderText({ ...base, collapseByDefault: false })).toEqual({
      text: 'Run tests',
      liveStep: true
    })
  })

  it('keeps the count-bearing summary while live when collapse by default is on', () => {
    expect(mobileNativeChatToolRunHeaderText({ ...base, collapseByDefault: true })).toEqual({
      text: 'Running 2 commands',
      liveStep: false
    })
  })

  it('uses the settled sentence or fallback when no step is live', () => {
    expect(
      mobileNativeChatToolRunHeaderText({
        ...base,
        live: false,
        collapseByDefault: false
      })
    ).toEqual({ text: 'Running 2 commands', liveStep: false })
    expect(
      mobileNativeChatToolRunHeaderText({
        live: true,
        latestWords: null,
        sentence: null,
        fallbackLabel: 'Result',
        collapseByDefault: false
      })
    ).toEqual({ text: 'Result', liveStep: false })
  })
})
